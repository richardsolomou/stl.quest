import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DrizzleRepository } from '../db/repository'
import { LocalAssetStore } from '../adapters/filesystem'
import { isNotFound, S3AssetStore } from '../adapters/s3'
import { WebDAVAssetStore, webdavClient } from '../adapters/webdav'
import { guardedAgents } from '../adapters/outbound'
import { DropboxAssetStore } from '../adapters/dropbox'
import { BoxAssetStore } from '../adapters/box'
import { GoogleDriveAssetStore } from '../adapters/googleDrive'
import { OneDriveAssetStore } from '../adapters/oneDrive'
import { UploadStaging } from '../adapters/staging'
import { TusUploadStore } from '../adapters/tus'
import { publishWorkspaceEvent, RealtimeEventBus, type RealtimePublish } from '../adapters/events'
import { OptionalPostHogTelemetry, refusal, setActiveTelemetry, withServerSpan, withTelemetryContext } from './optionalTelemetry'
import { resolveAuthAdapterConfig } from '../adapters/auth'
import { buildEmailDelivery, resolveSmtpConfig, type EmailDelivery } from '../adapters/email'
import { postHogEmailDelivery } from '../adapters/postHogEmail'
import { postHogEmailConfig } from '../adapters/postHogEmailConfig'
import { cloudStorageProviderName, isCloudStorageConfig, isCloudStorageProvider } from '../core/auth'
import { apiTokenScopeFor, apiTokenUseDue } from '../core/apiTokens'
import { errorMessage } from '../core/error'
import { STALE_MODEL_COPY_MS } from '../core/modelCopyHold'
import { oneAtATime, STLQuestService, type Serial } from '../core/services'
import { normalizeBoardConfig, seesOnlyOwnRequests } from '../core/visibility'
import { workflow } from '../core/workflow'
import { accountDeletionWorkspaces, leavesNoSuperAdmin, MEMBER_ACTIVITY_INTERVAL_MS, workspaceAccess } from '../core/workspaces'
import { AssetGenerationQueue, resolveAssetQueueLimits } from './assets/queue'
import { PlateFiles, sweepPlateDirectories } from './plateFile'
import { APIError } from 'better-auth/api'
import { createAuth } from './auth'
import { signUnsubscribeToken, unsubscribeAddress, verifyUnsubscribeToken } from './stageEmailUnsubscribe'
import type { AppleAccountEvent } from './appleAuth'
import { deliveryTracker, emailNotifier, measuredEmail, readEmailBranding, workspaceMailer, type DeliveryTracker } from './notifications'
import { everyChannel, pushNotifier } from './pushNotifications'
import { expoPushSenderFromEnvironment, type PushSender } from '../adapters/expoPush'
import type {
  AssignableWorkspaceRole,
  BoardConfig,
  Identity,
  Repository,
  NativeSocialSignInConfig,
  SelfSignupConfig,
  StorageConfig,
  StorageMigration,
  TelemetryConfig,
  UploadStagingArea,
  UploadStore,
  WorkspaceSummary,
} from '../core/types'
import { logger, logJobFailure, setTelemetryExporters } from './logger'
import { nativeAppBinding } from './nativeAttestation'
import { diagnostics } from './operations'
import { decryptSetting, getStoredIntegrationConfig, type EncryptedSetting } from './integrations'
import { adoptDeploymentCloudConnections, cloudStorageApp, cloudStorageConnection, rotateCloudRefreshToken } from './cloudStorage'
import { userImage } from './avatar'
import { normalizeAuthHeaders } from './authCookies'
import { acquireDataDirectoryLease, networkFilesystem } from './dataSafety'
import {
  LEGACY_STORAGE_NAMESPACE_SETTING,
  LEGACY_CLOUD_STORAGE_CLEANUP_SETTING,
  MANAGED_STORAGE_CLEANUP_SETTING,
  STORAGE_MIGRATION_SETTING,
  STORAGE_RUNTIME_REVISION_SETTING,
  StorageMigrationCoordinator,
  completeManagedStorageCleanup,
  type LegacyCloudStorageCleanup,
} from './storageMigration'
import { organization } from '../db/schema'
import { publicOrigin } from './origins'
import { currentRequest, setRequestIdentity } from './requestContext'
import { serverMessages, setRequestLocale } from './locale'
import { isLocale } from '../core/i18n/locales'
import { pendingAssetMigrations, runAssetMigrations } from './assetMigrations'
import { assertDistributedWorkspaceReadiness, resolveDistributedConfig } from './distributed'
import { detached } from './detached'
import { createDistributedRuntime, type DistributedRuntime } from './distributedRuntime'
import { isAssetMissing } from '../adapters/missingFile'
import { createRealtime, type RealtimeViewerLookup } from './realtime'
import { channelPolicy } from './realtimeChannels'
import { withWorkLease, type WorkLocker, type WorkLockOptions } from './workLock'
import { startLeasedSweep } from './leasedSweep'
import { prunePendingOrders } from './pendingOrderPrune'
import {
  deliverDueWebhooks,
  emailWebhookSwitchedOff,
  pruneWebhookDeliveries,
  WEBHOOK_PRUNE_INTERVAL_MS,
  WEBHOOK_SWEEP_INTERVAL_MS,
} from './webhooks'
import { webhookSender } from './webhookSender'
import { WorkspaceRuntimeRegistry } from './workspaceRuntimeRegistry'
import { observeOutboundRequests } from './outboundRequests'
import { reportRuntimeMetrics } from './runtimeMetrics'
import { tracedAssetStore } from './tracedAssetStore'
import {
  buildManagedAssetStore,
  clearManagedStoragePrefix,
  managedStorageRoom,
  QuotaAssetStore,
  QuotaUploadStaging,
} from './managedStorage'
import { deploymentType, HOSTED_OWNED_WORKSPACE_LIMIT, hostedDeployment } from './hosted'
import { cancelStripeSubscriptionNow } from './billing'
import { basePath } from '../basePath'
import { signSlicerLink, verifySlicerLink, type SlicerLinkClaims } from './slicerLinks'
import { guestClientKey, signPublicFormToken, verifyPublicFormToken } from './publicRequestForm'
import { openRequestForm } from '../core/requestForm'
import { normalizeBasePath } from '../core/basePath'

const workflowVersion = workflow.statuses.map((status) => status.id).join(':')
// Storage recovery runs a full crash-recovery and asset-migration pass, which can run far longer
// than the upload path's 30s default. A replica contending for the lease should wait for the
// current holder to finish rather than time out and boot degraded, so the wait is unbounded; the
// lock is heartbeat-refreshed, so if the holder dies its lease expires and the waiter takes over.
const RECOVERY_LEASE_OPTIONS: WorkLockOptions = { acquireTimeout: Number.POSITIVE_INFINITY, retryInterval: 1_000 }
const DISTRIBUTED_RUNTIME_MODE_SETTING = 'distributed-runtime-mode'
const LEGACY_DISTRIBUTED_RUNTIME_SETTING = 'distributed-runtime-enabled'
const NOTIFICATION_SHUTDOWN_TIMEOUT_MS = 5_000
const AUTO_ARCHIVE_INTERVAL_MS = 60 * 60_000
const PENDING_ORDER_PRUNE_INTERVAL_MS = 60 * 60_000
const GUEST_UPLOAD_EXPIRY_INTERVAL_MS = 10 * 60_000
const STORAGE_FAILURE_RECOVERY_INTERVAL_MS = 10 * 60_000
const STORAGE_FAILURE_RECOVERY_BATCH = 25
export async function resolveStorageConfig(repository: Repository): Promise<StorageConfig> {
  const encrypted = await repository.getSetting<EncryptedSetting>('storageEncrypted')
  const configured = encrypted ? decryptSetting<StorageConfig>(encrypted) : await repository.getSetting<StorageConfig>('storage')
  if (configured?.adapter !== 'local') return configured ?? { adapter: 'local', root: path.resolve(process.env.PRINTS_DIR ?? '/prints') }
  return { adapter: 'local', root: path.resolve(process.env.PRINTS_DIR_OVERRIDE?.trim() || configured.root) }
}

export const SELF_SIGNUP_SETTING = 'self-signup'

export async function resolveSelfSignupConfig(repository: {
  getSetting<T>(key: string): Promise<T | undefined>
}): Promise<SelfSignupConfig> {
  return { enabled: (await repository.getSetting<SelfSignupConfig>(SELF_SIGNUP_SETTING))?.enabled !== false }
}

/**
 * A key of its own, since releases before the app binding read `native-social-sign-in` as leave to start a sign-in no app
 * proved and return it to the custom scheme any app could claim. A replica still on one, or a rollback, then never reads a
 * choice made for the checked sign-in as that leave.
 */
export const NATIVE_SOCIAL_SIGN_IN_SETTING = 'verified-native-social-sign-in'

/**
 * Whether a super admin turned on provider sign-in in the app. It takes effect only on platforms this deployment binds a
 * start to the real app on (`NativeAppBinding`), so with no binding the app keeps to password sign-in whatever it says.
 */
export async function resolveNativeSocialSignInConfig(repository: {
  getSetting<T>(key: string): Promise<T | undefined>
}): Promise<NativeSocialSignInConfig> {
  return { enabled: (await repository.getSetting<NativeSocialSignInConfig>(NATIVE_SOCIAL_SIGN_IN_SETTING))?.enabled === true }
}

export async function resolveTelemetryConfig(repository: { getSetting<T>(key: string): Promise<T | undefined> }): Promise<TelemetryConfig> {
  return { enabled: (await repository.getSetting<TelemetryConfig>('telemetry'))?.enabled !== false }
}

async function processManagedStorageDeletionQueue(repository: DrizzleRepository, onlyWorkspaceId?: string) {
  for (const workspaceId of await repository.managedStorageDeletionQueue()) {
    if (onlyWorkspaceId && workspaceId !== onlyWorkspaceId) continue
    if (await repository.workspaceById(workspaceId)) continue
    try {
      await clearManagedStoragePrefix(workspaceId)
      await repository.completeManagedStorageDeletion(workspaceId)
    } catch (error) {
      logger.warn(
        { err: error, event: 'managed_storage_deletion_cleanup_pending', workspace_id: workspaceId },
        'deleted workspace storage cleanup will retry on startup',
      )
    }
  }
}

export async function resolveBoardConfig(repository: Repository): Promise<BoardConfig> {
  return normalizeBoardConfig(await repository.getSetting<Partial<BoardConfig>>('board'))
}

/** The single answer every board read is scoped by: does this member only ever see their own requests? */
export async function memberSeesOnlyOwnRequests(repository: Repository, identity: Pick<Identity, 'id' | 'role'>) {
  return seesOnlyOwnRequests(await resolveBoardConfig(repository), identity)
}

export function workspaceStorageConfig(config: StorageConfig, workspaceId?: string, legacyNamespaced = false): StorageConfig {
  if (!workspaceId || (workspaceId === 'legacy-workspace' && !legacyNamespaced)) return config
  return namespacedStorageConfig(config, workspaceId)
}

function namespacedStorageConfig(config: StorageConfig, workspaceId: string): StorageConfig {
  if (config.adapter === 'managed') return config
  if (config.adapter === 'local') return { ...config, root: path.join(config.root, workspaceId) }
  if (config.adapter === 's3') return { ...config, prefix: [config.prefix, workspaceId].filter(Boolean).join('/') }
  if (isCloudStorageConfig(config))
    return {
      ...config,
      root: config.layout === 'workspace-root-v1' ? `stlquest-${workspaceId}` : [config.root, workspaceId].filter(Boolean).join('/'),
    }
  return { ...config, root: [config.root, workspaceId].filter(Boolean).join('/') }
}

export function canonicalCloudStorageConfig(config: StorageConfig): StorageConfig | undefined {
  if (!isCloudStorageConfig(config) || config.layout === 'workspace-root-v1') return undefined
  return { ...config, root: '', layout: 'workspace-root-v1' }
}

export async function buildAssetStore(config: StorageConfig, repository?: Repository, workspaceId?: string, workLocker?: WorkLocker) {
  return tracedAssetStore(await createAssetStore(config, repository, workspaceId, workLocker), config.adapter)
}

async function createAssetStore(config: StorageConfig, repository?: Repository, workspaceId?: string, workLocker?: WorkLocker) {
  const legacyNamespaced = workspaceId === 'legacy-workspace' && (await repository?.getSetting(LEGACY_STORAGE_NAMESPACE_SETTING)) === true
  const workspaceConfig = workspaceStorageConfig(config, workspaceId, legacyNamespaced)
  const generatedCloudRoot = isCloudStorageConfig(config) && config.layout === 'workspace-root-v1'
  if (workspaceConfig.adapter === 'managed') {
    if (!workspaceId) throw new Error('managed storage requires a workspace')
    if (!repository) throw new Error('managed storage requires a repository')
    return buildManagedAssetStore(workspaceId, repository, workLocker)
  }
  // Hosted workspaces supply these endpoints themselves, so they must not reach the hosting network.
  const agents = hostedDeployment() ? guardedAgents() : undefined
  if (workspaceConfig.adapter === 's3') return new S3AssetStore(workspaceConfig, agents)
  if (workspaceConfig.adapter === 'webdav') return new WebDAVAssetStore(workspaceConfig, webdavClient(workspaceConfig, agents))
  if (isCloudStorageProvider(workspaceConfig.adapter)) {
    if (!repository) throw new Error(`${cloudStorageProviderName(workspaceConfig.adapter)} storage requires a repository`)
    // App credentials come from the deployment; the authorised account comes from the workspace using it.
    const deployment = repository instanceof DrizzleRepository ? deploymentSettings(repository) : repository
    const provider = workspaceConfig.adapter
    const credentials = {
      ...((await cloudStorageApp(deployment, provider)) ?? { clientId: '', clientSecret: '' }),
      refreshToken: (await cloudStorageConnection(repository, provider))?.refreshToken,
    }
    if (provider === 'dropbox') return new DropboxAssetStore(workspaceConfig.root, credentials)
    if (provider === 'google-drive') return new GoogleDriveAssetStore(workspaceConfig.root, credentials, generatedCloudRoot)
    if (provider === 'box')
      return new BoxAssetStore(
        workspaceConfig.root,
        credentials,
        (refreshToken) => void rotateCloudRefreshToken(repository, provider, refreshToken),
        generatedCloudRoot,
      )
    return new OneDriveAssetStore(
      workspaceConfig.root,
      credentials,
      (refreshToken) => void rotateCloudRefreshToken(repository, provider, refreshToken),
    )
  }
  return new LocalAssetStore(workspaceConfig.root)
}

/** Invite and integration tokens are random, so a fast hash at rest is enough to keep a leaked database from using them. */
export function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function deploymentSettings(repository: DrizzleRepository) {
  return {
    getSetting: async <T>(key: string) => await repository.getDeploymentSetting<T>(key),
    setSetting: async (key: string, value: unknown) => await repository.setDeploymentSetting(key, value),
  }
}

async function resolveAuthSecret(repository: DrizzleRepository) {
  const existing = await repository.getDeploymentSetting<string>('authSecret')
  if (existing) return existing
  const secret = crypto.randomBytes(32).toString('base64url')
  await repository.setDeploymentSetting('authSecret', secret)
  return secret
}

type WorkspaceRecord = Omit<WorkspaceSummary, 'role'>

export function resolveAuthUrl() {
  const configured = process.env.BETTER_AUTH_URL?.trim()
  if (!configured) return undefined
  const url = new URL(configured)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('BETTER_AUTH_URL must use http or https')
  const prefix = basePath()
  if (!prefix) return configured.replace(/\/$/, '')
  // Under a base path Better Auth gets the origin and its own prefixed `basePath`, so any path here must be that prefix.
  if (!['', prefix].includes(normalizeBasePath(url.pathname)))
    throw new Error(`BETTER_AUTH_URL must not have a path other than BASE_PATH (${prefix})`)
  return url.origin
}

async function createApp() {
  let repository: DrizzleRepository | undefined
  let telemetry: OptionalPostHogTelemetry | undefined
  let distributedRuntime: DistributedRuntime | undefined
  const authUrl = resolveAuthUrl()
  // Assigned once the workspace lookup exists; requests reach the token route only after the app has started.
  let realtimeViewer: RealtimeViewerLookup = () => undefined
  const realtime = createRealtime((request) => realtimeViewer(request), channelPolicy)
  const dataDirectory = path.resolve(process.env.DATA_DIR ?? '/data')
  const distributedConfig = resolveDistributedConfig()
  const lease = distributedConfig ? undefined : acquireDataDirectoryLease(dataDirectory)
  const telemetrySetting: TelemetryConfig = { enabled: false }
  const startTelemetry = (config: TelemetryConfig) => {
    telemetrySetting.enabled = config.enabled
    if (telemetry) return telemetry
    const started = new OptionalPostHogTelemetry(() => telemetrySetting.enabled, {
      app_version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'development',
      deployment_type: deploymentType(),
    })
    telemetry = started
    setActiveTelemetry(started)
    setTelemetryExporters({
      exception: (error, properties) => started.exception(error, properties),
      log: (record) => started.log(record),
    })
    return started
  }
  const stopMeasuring: (() => void)[] = []
  const releaseResources = async () => {
    for (const stop of stopMeasuring) stop()
    await closeRealtime(realtime)
    try {
      await telemetry?.shutdown()
    } finally {
      setActiveTelemetry(undefined)
      setTelemetryExporters(undefined)
      await repository?.close()
      await distributedRuntime?.close()
      lease?.release()
    }
  }
  try {
    const filesystem = distributedConfig ? undefined : networkFilesystem(dataDirectory)
    if (filesystem && !process.env.DATABASE_URL) {
      logger.warn({ event: 'unsafe_data_filesystem', filesystem }, 'SQLite data directory is on an unsafe network filesystem')
    }
    distributedRuntime = distributedConfig
      ? await createDistributedRuntime(distributedConfig, (error) =>
          logger.warn({ err: error, event: 'distributed_coordination_failed' }, 'distributed coordination failed'),
        )
      : undefined
    repository = await withWorkLease(distributedRuntime?.workLocker, 'database-migrations', async () =>
      DrizzleRepository.open(undefined, logger, async (unmigrated) => {
        // A failed migration should reach error tracking. A new database, or one whose settings cannot be read yet, may
        // hold a choice to keep telemetry off, so nothing is sent until the setting is read after migrating.
        const config = await resolveTelemetryConfig(deploymentSettings(unmigrated)).catch(() => undefined)
        if (config) startTelemetry(config)
      }),
    )
    if (process.env.NODE_ENV === 'test' && (await repository.listWorkspaces()).length === 0) {
      await repository.database
        .insert(organization)
        .values({ id: 'test-workspace', name: 'Test workspace', slug: 'test-workspace', createdAt: new Date() })
        .run()
    }

    if (distributedConfig) {
      const previousMode = await repository.getDeploymentSetting<'local' | 'distributed'>(DISTRIBUTED_RUNTIME_MODE_SETTING)
      const distributedPreviouslyEnabled =
        previousMode === 'distributed' ||
        (previousMode === undefined && (await repository.getDeploymentSetting<boolean>(LEGACY_DISTRIBUTED_RUNTIME_SETTING)) === true)
      const readiness = await mapConcurrent(await repository.listWorkspaces(), 8, async (workspace) => {
        const scopedRepository = await repository!.scoped(workspace.id)
        const [storage, migration, activeUploadIds] = await Promise.all([
          resolveStorageConfig(scopedRepository),
          scopedRepository.getSetting<StorageMigration>(STORAGE_MIGRATION_SETTING),
          scopedRepository.activeUploadIds(Date.now()),
        ])
        const hasLocalActiveUploads = await localActiveUploads(activeUploadIds, distributedPreviouslyEnabled, distributedRuntime!.datastore)
        return {
          slug: workspace.slug,
          localStorageInUse: storage.adapter === 'local' && (await scopedRepository.hasRequests()),
          hasActiveUploads: hasLocalActiveUploads,
          storageMigrationRunning: migration?.state === 'running',
        }
      })
      assertDistributedWorkspaceReadiness(readiness)
    }

    const localStaging = distributedRuntime ? undefined : new UploadStaging()
    const staging = distributedRuntime?.staging ?? localStaging!
    const localTusUploads = distributedRuntime ? undefined : new TusUploadStore(dataDirectory)
    const tusUploads = distributedRuntime?.uploads ?? localTusUploads!
    const uploadDatastore = distributedRuntime?.datastore ?? localTusUploads!.datastore
    const uploadLocker = distributedRuntime?.locker
    await staging.initialize()
    await repository.setDeploymentSetting(DISTRIBUTED_RUNTIME_MODE_SETTING, distributedConfig ? 'distributed' : 'local')
    await processManagedStorageDeletionQueue(repository)
    const settings = deploymentSettings(repository)
    const appTelemetry = startTelemetry(await resolveTelemetryConfig(settings))
    stopMeasuring.push(observeOutboundRequests(appTelemetry))
    if (hostedDeployment())
      stopMeasuring.push(
        reportRuntimeMetrics((name, value, options) => appTelemetry.gauge(name, value, options), { instance: os.hostname() }),
      )
    await adoptDeploymentCloudConnections(repository)
    const storedIntegrations = await getStoredIntegrationConfig(settings)
    const authConfig = resolveAuthAdapterConfig(storedIntegrations)
    const postHogEmail = postHogEmailConfig()
    const email = measuredEmail(
      postHogEmail ? postHogEmailDelivery(postHogEmail) : buildEmailDelivery(resolveSmtpConfig(storedIntegrations)),
      'deployment',
    )
    const notificationDeliveries = deliveryTracker()
    const push = expoPushSenderFromEnvironment({
      onUnregistered: (tokens) => repository!.forgetPushTokens(tokens),
      log: (event, detail) => logger.warn({ event, ...detail }, 'push delivery problem'),
    })
    type WorkspaceRuntime = Awaited<ReturnType<typeof createWorkspaceRuntime>>
    let runtimeRegistry: WorkspaceRuntimeRegistry<WorkspaceRecord, WorkspaceRuntime>

    const sessionIdentity = (session: NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>): Identity => {
      const { user } = session
      return {
        id: user.id,
        email: user.email,
        name: user.name,
        image: userImage(user.email, user.image),
        role: 'requester',
        superAdmin: user.role === 'super_admin',
        twoFactorEnabled: user.twoFactorEnabled ?? false,
        impersonatedBy: session.session.impersonatedBy ?? undefined,
        locale: isLocale(user.locale) ? user.locale : undefined,
      }
    }

    const identity = async (headers: Headers): Promise<Identity | undefined> => {
      const session = await auth.api.getSession({ headers: normalizeAuthHeaders(headers) })
      const found = session ? sessionIdentity(session) : undefined
      setRequestLocale(found?.locale)
      return found
    }

    const authSecret = await resolveAuthSecret(repository)
    const appBinding = nativeAppBinding({
      log: (event, detail) => logger.warn({ event, ...detail }, 'native app binding problem'),
    })
    const auth = createAuth(repository.database, authSecret, {
      nativeAppBinding: appBinding,
      onUserDeleting: async (userId) => {
        try {
          const removed = await accountDeletionPlan(userId, { begun: true })
          await repository!.handOverManagedStorage(
            userId,
            removed.map(({ id }) => id),
            HOSTED_OWNED_WORKSPACE_LIMIT,
          )
          await withServerSpan('account_deletion.requests', async () => {
            for (const workspace of await repository!.listWorkspaces()) await (await runtime(workspace)).service.removeOwnedRequests(userId)
          })
          for (const workspace of removed) await purgeWorkspace(workspace.id, () => repository!.deleteWorkspaceRecord(workspace.id))
        } catch (error) {
          // Better Auth answers anything but an APIError with a 500.
          if (error instanceof Response)
            throw new APIError(error.status as ConstructorParameters<typeof APIError>[0], { message: await error.text() })
          throw error
        }
      },
      claimInvite: async (token, recipientEmail) => await repository!.claimInviteGlobally(hashToken(token), Date.now(), recipientEmail),
      completeInvite: async (id, userId) => await repository!.completeInviteGlobally(id, userId),
      selfSignupAllowed: async () => (await resolveSelfSignupConfig(settings)).enabled,
      nativeSocialSignInAllowed: async () => (await resolveNativeSocialSignInConfig(settings)).enabled,
      inviteClaimable: async (token, recipientEmail) =>
        await repository!.inviteClaimableGlobally(hashToken(token), Date.now(), recipientEmail),
      auth: { ...authConfig, passwordReset: authConfig.password && Boolean(email && authUrl) },
      email,
      baseURL: authUrl,
      capture: (person, event, properties) => appTelemetry.capture(person, event, properties),
      onError: (error) => {
        const request = currentRequest()
        logger.error(
          { err: error, event: 'authentication_failed', path: request ? new URL(request.url).pathname : undefined },
          'authentication failed',
        )
      },
    })

    const requireIdentity = async (headers: Headers) => {
      const found = await identity(headers)
      if (!found) throw new Response(serverMessages().server.access.unauthenticated, { status: 401 })
      await repository!.ensurePersonalWorkspace(found, serverMessages().common)
      setRequestIdentity(found)
      return found
    }

    runtimeRegistry = new WorkspaceRuntimeRegistry({
      create: (workspace) =>
        withServerSpan('workspace.start', () =>
          detached(() =>
            createWorkspaceRuntime({
              rootRepository: repository!,
              workspace,
              staging,
              tusUploads,
              telemetry: appTelemetry,
              workLocker: distributedRuntime?.workLocker,
              publish: realtime.publish,
              replicaEvents: distributedRuntime?.events,
              notifications: {
                email,
                push,
                appUrl: () => appUrl(authUrl ?? currentRequestOrigin()),
                deliveries: notificationDeliveries,
                unsubscribeToken: (requestId, address) => signUnsubscribeToken(authSecret, workspace.id, requestId, address),
              },
              invalidate: async () => await runtimeRegistry.invalidate(workspace.id),
            }),
          ),
        ),
      current: async (runtime) => await storageRuntimeIsCurrent(runtime.repository, runtime.storageRevision),
      revisionTtlMs: 5_000,
    })
    const runtime = async (workspace: WorkspaceRecord) => await runtimeRegistry.get(workspace.id, workspace)
    if (distributedRuntime)
      resetOnRemoteStorageChange(distributedRuntime.events, async (workspaceId) => await runtimeRegistry.invalidate(workspaceId))

    const activeUploadIds = new Set<string>()
    for (const workspace of await repository.listWorkspaces()) {
      const scopedRepository = await repository.scoped(workspace.id)
      for (const uploadId of await scopedRepository.expireUploads(Date.now())) await staging.remove(staging.uploadPart(uploadId))
      for (const uploadId of await scopedRepository.activeUploadIds(Date.now())) activeUploadIds.add(uploadId)
    }
    await localStaging?.sweepUploads(activeUploadIds)
    const { cleanExpiredTusUploads } = await import('./uploads')
    await cleanExpiredTusUploads(uploadDatastore)
    await sweepPlateDirectories()
    for (const workspace of await repository.listWorkspaces()) {
      const scopedRepository = await repository.scoped(workspace.id)
      if (
        !(await pendingAssetMigrations(scopedRepository)) ||
        (await scopedRepository.listRequests()).length > 0 ||
        (await scopedRepository.listOperations()).length > 0
      )
        continue
      const storage = await resolveStorageConfig(scopedRepository)
      const assets = await buildAssetStore(storage, scopedRepository, workspace.id)
      await runAssetMigrations(scopedRepository, assets).catch((error) => {
        // An empty workspace that was never opened has no storage folder yet, so it has no layout to clean up.
        // The workspace runtime creates the folder and runs the migrations when the workspace is first used.
        if (isAssetMissing(error)) return
        logger.warn(
          { err: error, event: 'workspace_asset_layout_cleanup_failed', workspace_id: workspace.id },
          'empty workspace asset layout cleanup failed',
        )
      })
    }
    const workspaceMembership = async (headers: Headers, workspaceSlug?: string) => {
      headers = normalizeAuthHeaders(headers)
      const session = await auth.api.getSession({ headers })
      if (!session) throw new Response(serverMessages().server.access.unauthenticated, { status: 401 })
      const baseIdentity = sessionIdentity(session)
      const personalWorkspace = await repository!.ensurePersonalWorkspace(baseIdentity, serverMessages().common)
      const workspaces = await repository!.listWorkspacesForUser(baseIdentity.id)
      if (workspaceSlug) {
        const membership = workspaces.find((candidate) => candidate.slug === workspaceSlug)
        if (!membership) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
        return { baseIdentity, membership }
      }
      const membership =
        workspaces.find((candidate) => candidate.id === session.session.activeOrganizationId) ?? personalWorkspace ?? workspaces[0]
      if (!membership) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
      if (session.session.activeOrganizationId !== membership.id) {
        await auth.api.setActiveOrganization({ body: { organizationId: membership.id }, headers })
      }
      return { baseIdentity, membership }
    }

    const memberActivityRecordedAt = new Map<string, number>()
    const recordMemberActivity = async (workspaceRuntime: WorkspaceRuntime, workspaceId: string, member: Identity) => {
      if (member.impersonatedBy) return
      const key = `${workspaceId}:${member.id}`
      const now = Date.now()
      if (now - (memberActivityRecordedAt.get(key) ?? 0) < MEMBER_ACTIVITY_INTERVAL_MS) return
      memberActivityRecordedAt.set(key, now)
      await workspaceRuntime.repository.recordMemberActivity(member.id, now).catch((error) => {
        logger.warn({ err: error, event: 'member_activity_record_failed', workspace_id: workspaceId }, 'member activity record failed')
      })
    }

    const workspace = async (headers: Headers, workspaceSlug?: string) => {
      const { baseIdentity, membership } = await workspaceMembership(headers, workspaceSlug)
      const workspaceRuntime = await runtime(membership)
      await recordMemberActivity(workspaceRuntime, membership.id, baseIdentity)
      const workspaceIdentity: Identity = {
        ...baseIdentity,
        role: workspaceAccess(membership.role),
        workspaceRole: membership.role,
        workspaceId: membership.id,
        workspaceSlug: membership.slug,
      }
      setRequestIdentity(workspaceIdentity)
      return { ...workspaceRuntime, workspace: membership, identity: workspaceIdentity }
    }

    /**
     * The workspace a signed slicer link opens, as the member who asked for it, or undefined once the link no longer
     * verifies or that member has left the workspace; the caller still checks the member may see what it names.
     */
    const slicerLinkWorkspace = async (payload: string, signature: string) => {
      const claims = verifySlicerLink(authSecret, payload, signature)
      if (!claims) return undefined
      const membership = (await repository!.listWorkspacesForUser(claims.userId)).find(({ id }) => id === claims.workspaceId)
      if (!membership) return undefined
      return {
        ...(await runtime(membership)),
        link: claims,
        identity: { id: claims.userId, role: workspaceAccess(membership.role) },
      }
    }

    /**
     * Stops a contact's stage emails from the link in one of them. False for a link that does not verify, a request or
     * workspace that is gone, or a contact whose address changed since the email was sent.
     */
    const unsubscribeContact = async (token: string) => {
      const claims = verifyUnsubscribeToken(authSecret, token)
      const found = claims && (await repository!.workspaceById(claims.workspaceId))
      if (!claims || !found) return false
      const { service } = await runtime(found)
      return await service.unsubscribeContact(claims.requestId, (address) => unsubscribeAddress(authSecret, address) === claims.address)
    }

    /** The workspace whose public form page issued `token`, or undefined once the token no longer verifies or the workspace is gone. */
    const publicFormWorkspace = async (token: string) => {
      const workspaceId = verifyPublicFormToken(authSecret, token)
      const found = workspaceId ? await repository!.workspaceById(workspaceId) : undefined
      return found ? { ...(await runtime(found)), workspace: found } : undefined
    }

    realtimeViewer = async (request) => {
      let context: Awaited<ReturnType<typeof workspace>>
      try {
        context = await workspace(request.headers)
      } catch (error) {
        if (error instanceof Response) return undefined
        throw error
      }
      const viewer = context.identity
      return {
        id: viewer.id,
        info: { id: viewer.id, name: viewer.name, image: viewer.image },
        workspace: {
          id: context.workspace.id,
          slug: context.workspace.slug,
          boardPresence: !(await memberSeesOnlyOwnRequests(context.repository, viewer)),
        },
      }
    }

    const setActiveWorkspace = async (workspaceId: string, headers: Headers) => {
      headers = normalizeAuthHeaders(headers)
      const baseIdentity = await requireIdentity(headers)
      const membership = (await repository!.listWorkspacesForUser(baseIdentity.id)).find((candidate) => candidate.id === workspaceId)
      if (!membership) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
      await auth.api.setActiveOrganization({ body: { organizationId: membership.id }, headers })
      return membership
    }

    const createWorkspace = async (headers: Headers, name: string) => {
      const { baseIdentity } = await workspaceMembership(headers)
      return await repository!.createWorkspace(baseIdentity, name, {}, hostedDeployment() ? HOSTED_OWNED_WORKSPACE_LIMIT : undefined)
    }

    // Without another owned workspace to inherit the flag, ensurePersonalWorkspace creates a new one once the user has no workspace left.
    const personalWorkspaceSuccessor = async (userId: string, workspaceId: string) => {
      if (!(await repository!.isPersonalWorkspace(userId, workspaceId))) return undefined
      return (await repository!.listWorkspacesForUser(userId)).find(
        (candidate) => candidate.id !== workspaceId && candidate.role === 'owner',
      )
    }

    const deleteWorkspace = async (headers: Headers, workspaceSlug: string, confirmation: string) => {
      const { baseIdentity, membership } = await workspaceMembership(headers, workspaceSlug)
      if (membership.role !== 'owner') throw new Response(serverMessages().server.workspace.cannotDelete, { status: 403 })
      if (confirmation !== membership.name) throw new Response(serverMessages().server.workspace.nameMismatch, { status: 400 })
      const workspaces = await repository!.listWorkspacesForUser(baseIdentity.id)
      if (workspaces.length <= 1) throw new Response(serverMessages().server.workspace.cannotDeleteOnly, { status: 409 })
      await (await runtime(membership)).assertAssetsMutable()
      const nextWorkspace = workspaces.find((candidate) => candidate.id !== membership.id)!
      const personalSuccessor = await personalWorkspaceSuccessor(baseIdentity.id, membership.id)
      await purgeWorkspace(membership.id, async () => {
        await auth.api.deleteOrganization({ body: { organizationId: membership.id }, headers })
      })
      if (personalSuccessor) await repository!.setPersonalWorkspace(baseIdentity.id, personalSuccessor.id)
      await auth.api.setActiveOrganization({ body: { organizationId: nextWorkspace.id }, headers })
      appTelemetry.capture(baseIdentity.id, 'workspace_deleted', { deleted_by: 'owner' })
      return nextWorkspace
    }

    const superAdminTarget = async (headers: Headers, workspaceId: string) => {
      const actor = await requireIdentity(headers)
      if (!actor.superAdmin) throw new Response(serverMessages().server.access.forbidden, { status: 403 })
      const target = await repository!.workspaceById(workspaceId)
      if (!target) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
      return { actor, target }
    }

    const removeWorkspaceMemberAsSuperAdmin = async (headers: Headers, workspaceId: string, userId: string) => {
      const { actor, target } = await superAdminTarget(headers, workspaceId)
      await (await runtime(target)).service.removeWorkspaceMember(actor, userId)
      logger.info({ event: 'workspace_member_removed', actor: 'super_admin', workspace_id: workspaceId }, 'super admin removed a member')
    }

    const addWorkspaceMemberAsSuperAdmin = async (headers: Headers, workspaceId: string, userId: string, role: AssignableWorkspaceRole) => {
      const { actor, target } = await superAdminTarget(headers, workspaceId)
      await (await runtime(target)).service.addWorkspaceMember(actor, userId, role)
      logger.info({ event: 'workspace_member_added', actor: 'super_admin', workspace_id: workspaceId, role }, 'super admin added a member')
    }

    const deleteWorkspaceAsSuperAdmin = async (headers: Headers, workspaceId: string, confirmation: string) => {
      const { actor, target } = await superAdminTarget(headers, workspaceId)
      if (confirmation !== target.name) throw new Response(serverMessages().server.workspace.nameMismatch, { status: 400 })
      await (await runtime(target)).assertAssetsMutable()
      const owners = (await (await repository!.scoped(workspaceId)).listUsers()).filter((member) => member.workspaceRole === 'owner')
      const personalSuccessors = await Promise.all(
        owners.map(async (owner) => ({ userId: owner.id, successor: await personalWorkspaceSuccessor(owner.id, workspaceId) })),
      )
      await purgeWorkspace(workspaceId, async () => await repository!.deleteWorkspaceRecord(workspaceId))
      for (const { userId, successor } of personalSuccessors) if (successor) await repository!.setPersonalWorkspace(userId, successor.id)
      logger.info({ event: 'workspace_deleted', actor: 'super_admin', workspace_id: workspaceId }, 'super admin deleted a workspace')
      appTelemetry.capture(actor.id, 'workspace_deleted', { deleted_by: 'super_admin' })
    }

    const purgeWorkspace = (workspaceId: string, deleteRecord: () => Promise<void>) =>
      withServerSpan('workspace.purge', () => purgeWorkspaceData(workspaceId, deleteRecord))

    const purgeWorkspaceData = async (workspaceId: string, deleteRecord: () => Promise<void>) => {
      const scopedRepository = await repository!.scoped(workspaceId)
      const legacyNamespaced = (await scopedRepository.getSetting(LEGACY_STORAGE_NAMESPACE_SETTING)) === true
      const storage = workspaceStorageConfig(await resolveStorageConfig(scopedRepository), workspaceId, legacyNamespaced)
      const storageNamespaced = workspaceId !== 'legacy-workspace' || legacyNamespaced
      if (storage.adapter === 'managed') await repository!.queueManagedStorageDeletion(workspaceId)
      await runtimeRegistry.invalidate(workspaceId)
      await scopedRepository.refundManagedStorageUsage()
      await deleteRecord()
      publishWorkspaceEvent(realtime.publish, workspaceId, 'workspace.deleted')
      distributedRuntime?.events.publish(workspaceId)
      if (storage.adapter === 'managed') await processManagedStorageDeletionQueue(repository!, workspaceId)
      if (storage.adapter === 'local' && storageNamespaced) {
        try {
          await fs.promises.rm(storage.root, { recursive: true, force: true })
        } catch (error) {
          logger.warn(
            { err: error, event: 'workspace_storage_cleanup_failed', workspace_id: workspaceId },
            'deleted workspace but could not remove local files',
          )
        }
      }
    }

    // Every check that can refuse the deletion lives here and runs before anything changes. onUserDeleting runs them again once
    // the deletion has `begun`: by then a grant or subscription may be gone, so a model copy started since no longer refuses.
    // A user deleting their own account cancels their subscription as part of it; a super admin must cancel it in Stripe first.
    const accountDeletionPlan = (userId: string, options?: { cancelsSubscription?: boolean; begun?: boolean }) =>
      withServerSpan('account_deletion.checks', () => checkedAccountDeletion(userId, options), { failure: refusal })

    const checkedAccountDeletion = async (userId: string, { cancelsSubscription = false, begun = false } = {}) => {
      const { blocking, removed } = accountDeletionWorkspaces(await repository!.listOwnedWorkspaces(userId))
      if (blocking.length > 0) throw new Response(serverMessages().server.soleWorkspaceOwner(blocking), { status: 409 })
      const stranded = await repository!.managedStorageHandoverBlockers(
        userId,
        removed.map(({ id }) => id),
        HOSTED_OWNED_WORKSPACE_LIMIT,
      )
      if (stranded.length > 0) {
        throw new Response(serverMessages().server.account.includedStorageFull(stranded, HOSTED_OWNED_WORKSPACE_LIMIT), { status: 409 })
      }
      if (!cancelsSubscription && (await repository!.hasBillableSubscription(userId))) {
        throw new Response(serverMessages().server.account.activeSubscription, { status: 409 })
      }
      for (const record of await repository!.listWorkspaces()) {
        const { assertAssetsMutable, service } = await runtime(record)
        await assertAssetsMutable()
        if (!begun) await service.assertNoCopyRunning(userId)
      }
      return removed
    }

    // Apple asks for its grant to end with the account. It goes first, after the checks that can refuse the deletion and
    // before anything else changes, so an unconfirmed revocation leaves the account, its sessions and its credentials as they were.
    const revokeAppleGrant = async (userId: string) => {
      try {
        await withServerSpan('account_deletion.apple', () => auth.manageAccount.revokeAppleGrant(userId))
      } catch (error) {
        if (error instanceof APIError) throw new Response(error.message, { status: 502 })
        throw error
      }
    }

    const deleteAccount = async (headers: Headers, userId: string) => {
      const actor = await requireIdentity(headers)
      const removed = await accountDeletionPlan(userId)
      await revokeAppleGrant(userId)
      await auth.api.removeUser({ body: { userId }, headers: normalizeAuthHeaders(headers) })
      appTelemetry.capture(actor.id, 'account_deleted', { deleted_by: 'super_admin', deleted_workspace_count: removed.length })
      return { deletedWorkspaceCount: removed.length }
    }

    const isLastSuperAdmin = async (self: Identity) =>
      leavesNoSuperAdmin(Boolean(self.superAdmin), await repository!.otherAccountCounts(self.id))

    /** What the only super admin does first: the hosted service appoints another, since its users are not theirs to delete. */
    const lastSuperAdminRefusal = () => {
      const { lastHostedSuperAdmin, lastSuperAdmin } = serverMessages().server.account
      return hostedDeployment() ? lastHostedSuperAdmin : lastSuperAdmin
    }

    const accountDeletionPreview = async (headers: Headers) => {
      const self = await requireIdentity(headers)
      const { blocking, removed } = accountDeletionWorkspaces(await repository!.listOwnedWorkspaces(self.id))
      return {
        deletedWorkspaces: removed.map(({ name }) => name),
        blockingWorkspaces: blocking,
        lastSuperAdmin: await isLastSuperAdmin(self),
        cancelsSubscription: await repository!.hasBillableSubscription(self.id),
      }
    }

    const cancelSubscriptionsNow = async (userId: string) => {
      // Each row is marked as soon as Stripe cancels it, so a failure partway leaves no cancelled plan looking billable.
      for (const { id, stripeSubscriptionId } of await repository!.listBillableSubscriptions(userId)) {
        try {
          if (stripeSubscriptionId)
            await withServerSpan('account_deletion.subscription', () => cancelStripeSubscriptionNow(stripeSubscriptionId))
        } catch (error) {
          logger.error({ err: error, event: 'subscription_cancel_failed' }, 'could not cancel a subscription for account deletion')
          throw new Response(serverMessages().server.account.subscriptionNotCancelled, { status: 502 })
        }
        await repository!.markSubscriptionsCanceled([id], new Date())
      }
    }

    // Every account deletion, this one and a super admin's, ends in onUserDeleting, which runs the cleanup.
    const deleteOwnAccount = async (headers: Headers) => {
      const self = await requireIdentity(headers)
      if (self.impersonatedBy) throw new Response(serverMessages().server.account.impersonatedDeletion, { status: 403 })
      if (await isLastSuperAdmin(self)) throw new Response(lastSuperAdminRefusal(), { status: 409 })
      const removed = await accountDeletionPlan(self.id, { cancelsSubscription: true })
      await revokeAppleGrant(self.id)
      await cancelSubscriptionsNow(self.id)
      const { internalAdapter } = await auth.$context
      await internalAdapter.deleteUser(self.id)
      await internalAdapter.deleteUserSessions(self.id)
      appTelemetry.capture(self.id, 'account_deleted', { deleted_by: 'self', deleted_workspace_count: removed.length })
      return { deletedWorkspaceCount: removed.length }
    }

    // Apple tells us when someone stops using Apple with STL Quest or deletes their Apple account. A deleted Apple account
    // that was the only way into an STL Quest account takes that account with it, unless a deletion check refuses. A check
    // that refuses for now, such as during a storage migration or a store model copy, or while Stripe fails, answers Apple
    // with its error and keeps the Apple link, so Apple's next notice tries again; a refusal for good keeps the account and
    // drops the link.
    const appleAccountChanged = async (event: AppleAccountEvent) => {
      const stranded = await auth.manageAccount.appleAccountChanged(event)
      if (!stranded) return
      const { userId, superAdmin } = stranded
      const { internalAdapter } = await auth.$context
      try {
        if (leavesNoSuperAdmin(superAdmin, await repository!.otherAccountCounts(userId))) {
          throw new Response(lastSuperAdminRefusal(), { status: 409 })
        }
        const removed = await accountDeletionPlan(userId, { cancelsSubscription: true })
        await cancelSubscriptionsNow(userId)
        await internalAdapter.deleteUser(userId)
        await internalAdapter.deleteUserSessions(userId)
        appTelemetry.capture(userId, 'account_deleted', { deleted_by: 'apple', deleted_workspace_count: removed.length })
      } catch (error) {
        if (!(error instanceof Response) || error.status !== 409) throw error
        await stranded.removeLink()
        logger.warn(
          { event: 'apple_account_deletion_refused', status: error.status },
          'kept an account whose Apple account was deleted because a deletion check refused',
        )
      }
    }

    const publicWorkspace = async (slug: string) => {
      const found = await repository!.workspaceBySlug(slug)
      if (!found) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
      return runtime(found)
    }

    /** The public request a confirmation link's token hash opens and its workspace's runtime, or undefined once it was used. */
    const confirmationWorkspace = async (tokenHash: string) => {
      const found = await repository!.requestForConfirmationToken(tokenHash)
      return found && { ...(await runtime(found.workspace)), workspace: found.workspace, requestId: found.requestId }
    }

    /** The request a tracking link opens and its workspace's runtime, or undefined for a wrong or rotated token. */
    const trackingWorkspace = async (token: string) => {
      const found = await repository!.requestForTrackingToken(token)
      return found && { ...(await runtime(found.workspace)), workspace: found.workspace, requestId: found.requestId }
    }

    /**
     * The workspace at `slug` while its public form is open, else undefined. It checks the form before building
     * the workspace's runtime, so a guessed slug, or a workspace whose form is closed, builds nothing.
     */
    const publicFormBySlug = async (slug: string) => {
      const found = await repository!.workspaceBySlug(slug)
      if (!found || !(await openRequestForm(await repository!.scoped(found.id)))) return undefined
      return { ...(await runtime(found)), workspace: found }
    }

    const spoolmanWorkspace = async (tokenHash: string) => {
      const found = await repository!.workspaceForSpoolmanToken(tokenHash)
      if (!found) throw new Response(serverMessages().server.spoolman.notConnected, { status: 401 })
      return runtime(found)
    }

    /** The workspace and connection a store webhook names; undefined for a connection that is gone. */
    const storeWebhookTarget = async (connectionId: string) => {
      const found = await repository!.storeConnectionForWebhook(connectionId)
      return found && { runtime: await runtime(found.workspace), connection: found.connection }
    }

    /**
     * The workspace an API token opens, as the admin who created it or, for a slicer worker's token, only as a worker; or
     * undefined once the token is revoked, its scope or prefix is not one this release accepts, or its creator is no
     * longer an owner or admin there. Records the token's use, at most once a minute.
     */
    const apiWorkspace = async (token: string) => {
      const found = await repository!.apiTokenForHash(hashToken(token))
      // Checked before anything is recorded, so a token that opens nothing is never counted as used.
      const scope = found && apiTokenScopeFor(token, found.scope)
      if (!found || !scope || workspaceAccess(found.role) !== 'admin') return undefined
      const now = Date.now()
      if (apiTokenUseDue(found.lastUsedAt ?? undefined, now)) await repository!.recordApiTokenUse(found.workspace.id, found.id, now)
      const membership = { workspaceId: found.workspace.id, workspaceSlug: found.workspace.slug }
      // A slicer worker acts as no member of the workspace: only the estimate methods take its identity.
      const apiIdentity: Identity =
        scope === 'estimate'
          ? { ...found.user, ...membership, role: 'requester', estimateWorker: true }
          : { ...found.user, ...membership, role: 'admin', workspaceRole: found.role }
      setRequestIdentity(apiIdentity)
      return { ...(await runtime(found.workspace)), workspace: found.workspace, identity: apiIdentity, token: { scope } }
    }

    const defaultWorkspaceRuntime = async () => {
      const defaultWorkspace = (await repository!.listWorkspaces())[0]
      if (!defaultWorkspace) throw new Error('no workspace is available')
      return runtime(defaultWorkspace)
    }
    let closed = false
    let pendingOrderPrune: ReturnType<typeof startLeasedSweep> | undefined
    let webhookDelivery: ReturnType<typeof startLeasedSweep> | undefined
    let webhookPrune: ReturnType<typeof startLeasedSweep> | undefined
    let guestUploadExpiry: ReturnType<typeof startLeasedSweep> | undefined
    const close = async () => {
      if (closed) return
      closed = true
      logger.info({ event: 'application_stopping', active_workspaces: runtimeRegistry.size }, 'application stopping')
      try {
        await Promise.all([pendingOrderPrune?.stop(), guestUploadExpiry?.stop(), webhookDelivery?.stop(), webhookPrune?.stop()])
        await runtimeRegistry.close()
      } finally {
        if (!(await notificationDeliveries.drain(NOTIFICATION_SHUTDOWN_TIMEOUT_MS))) {
          logger.warn({ event: 'notification_shutdown_timed_out' }, 'notification emails did not finish sending before shutdown')
        }
        await releaseResources()
      }
    }

    logger.info(
      {
        event: 'application_started',
        workspace_count: (await repository.listWorkspaces()).length,
        password_auth: authConfig.password,
        social_provider_count: authConfig.socialProviders.length,
        telemetry_enabled: telemetrySetting.enabled,
      },
      'application started',
    )
    // Started last, so a failed startup leaves no sweep running against a closed database. It sweeps every workspace,
    // since a workspace's runtime exists only once someone opens it after a restart.
    pendingOrderPrune = startLeasedSweep({
      lockId: 'pending-order-prune',
      sweep: async () =>
        await prunePendingOrders(repository!, Date.now(), (workspaceId) =>
          publishWorkspaceEvent(realtime.publish, workspaceId, 'orders.pendingChanged'),
        ),
      intervalMs: PENDING_ORDER_PRUNE_INTERVAL_MS,
      workLocker: distributedRuntime?.workLocker,
      onError: (error, repeated) =>
        logJobFailure(error, repeated, { event: 'pending_order_prune_failed' }, 'pruning expired orders failed'),
    })
    // Visitors abandon most public form uploads, so their rows and files go once they expire, in every workspace.
    guestUploadExpiry = startLeasedSweep({
      lockId: 'guest-upload-expiry',
      sweep: async () => {
        for (const { id } of await repository!.listWorkspaces()) {
          const expired = await (await repository!.scoped(id)).expireGuestUploads(Date.now())
          for (const uploadId of expired) await uploadDatastore.remove(uploadId).catch(() => undefined)
        }
      },
      intervalMs: GUEST_UPLOAD_EXPIRY_INTERVAL_MS,
      workLocker: distributedRuntime?.workLocker,
      onError: (error, repeated) =>
        logJobFailure(error, repeated, { event: 'guest_upload_expiry_failed' }, 'removing expired guest uploads failed'),
    })
    // One workspace's deliveries can fail while the sweep goes on, every few seconds, so each workspace is an error once per streak.
    let webhookFailures: ReadonlySet<string> = new Set()
    const sendWebhook = webhookSender({ guarded: hostedDeployment() })
    webhookDelivery = startLeasedSweep({
      lockId: 'webhook-delivery',
      sweep: async () => {
        const failed = new Set<string>()
        await deliverDueWebhooks(repository!, {
          send: sendWebhook,
          telemetry: appTelemetry,
          onSwitchedOff: (workspaceId, endpointId) => {
            logger.warn(
              { event: 'webhook_endpoint_switched_off', workspace_id: workspaceId, endpoint_id: endpointId },
              'a webhook endpoint failed every attempt for three days and was switched off',
            )
            appTelemetry.capture('server', 'webhook_endpoint_switched_off', { workspace_id: workspaceId })
            // Tracked rather than awaited, so a slow mail server holds no sender; shutdown waits for it like other mail.
            const onError = (error: unknown) =>
              logger.warn(
                { err: error, event: 'webhook_switch_off_email_failed', workspace_id: workspaceId },
                'could not email admins about a switched-off webhook endpoint',
              )
            void notificationDeliveries.track(
              emailWebhookSwitchedOff({
                repository: repository!,
                workspaceId,
                endpointId,
                email,
                hosted: hostedDeployment(),
                appUrl: appUrl(authUrl),
                onError,
              }).then(() => undefined, onError),
            )
          },
          onError: (error, workspaceId) => {
            const repeated = webhookFailures.has(workspaceId) || failed.has(workspaceId)
            failed.add(workspaceId)
            logJobFailure(error, repeated, { event: 'webhook_delivery_failed', workspace_id: workspaceId }, 'delivering webhooks failed')
          },
        })
        webhookFailures = failed
      },
      intervalMs: WEBHOOK_SWEEP_INTERVAL_MS,
      workLocker: distributedRuntime?.workLocker,
      onError: (error, repeated) => logJobFailure(error, repeated, { event: 'webhook_delivery_failed' }, 'delivering webhooks failed'),
    })
    webhookPrune = startLeasedSweep({
      lockId: 'webhook-prune',
      sweep: async () => await pruneWebhookDeliveries(repository!, Date.now()),
      intervalMs: WEBHOOK_PRUNE_INTERVAL_MS,
      workLocker: distributedRuntime?.workLocker,
      onError: (error, repeated) =>
        logJobFailure(error, repeated, { event: 'webhook_prune_failed' }, 'pruning old webhook deliveries failed'),
    })

    return {
      repository,
      staging,
      realtime,
      uploadDatastore,
      uploadLocker,
      telemetry: appTelemetry,
      /** Applies a changed telemetry setting to this process at once. */
      applyTelemetrySetting: async (config: TelemetryConfig) => {
        telemetrySetting.enabled = config.enabled
        await appTelemetry.settingChanged()
      },
      auth,
      nativeAppBinding: appBinding,
      authCapabilities: {
        emailLinks: Boolean(authUrl && email),
        password: authConfig.password,
        socialProviders: authConfig.socialProviders,
        oidcName: authConfig.oidcName,
      },
      emailCapabilities: { configured: email !== undefined },
      emailDelivery: email,
      identity,
      requireIdentity,
      createWorkspace,
      deleteWorkspace,
      deleteWorkspaceAsSuperAdmin,
      addWorkspaceMemberAsSuperAdmin,
      removeWorkspaceMemberAsSuperAdmin,
      deleteAccount,
      accountDeletionPreview,
      deleteOwnAccount,
      appleAccountChanged,
      appleNotificationAudiences: auth.appleNotificationAudiences,
      setActiveWorkspace,
      workspace,
      signSlicerLink: (claims: SlicerLinkClaims) => signSlicerLink(authSecret, claims),
      slicerLinkWorkspace,
      publicWorkspace,
      trackingWorkspace,
      unsubscribeContact,
      signPublicFormToken: (workspaceId: string) => signPublicFormToken(authSecret, workspaceId),
      guestClientKey: (address: string) => guestClientKey(authSecret, address),
      publicFormWorkspace,
      publicFormBySlug,
      confirmationWorkspace,
      spoolmanWorkspace,
      storeWebhookTarget,
      apiWorkspace,
      defaultWorkspaceRuntime,
      listWorkspaces: async (userId: string) => await repository!.listWorkspacesForUser(userId),
      close,
    }
  } catch (error) {
    logger.error({ err: error, event: 'application_start_failed' }, 'application startup failed')
    await releaseResources()
    throw error
  }
}

function appUrl(origin: string | undefined) {
  return origin && `${origin}${basePath()}`
}

function currentRequestOrigin() {
  const request = currentRequest()
  return request ? publicOrigin(request) : undefined
}

async function closeRealtime(realtime: Pick<ReturnType<typeof createRealtime>, 'close'>) {
  try {
    await realtime.close()
  } catch (error) {
    logger.warn({ err: error, event: 'realtime_shutdown_timed_out' }, 'realtime publisher did not drain before shutdown')
  }
}

type WorkspaceRuntimeOptions = {
  rootRepository: DrizzleRepository
  workspace: WorkspaceRecord
  staging: UploadStagingArea
  tusUploads: UploadStore
  telemetry: OptionalPostHogTelemetry
  invalidate: () => Promise<void>
  workLocker?: WorkLocker
  publish?: RealtimePublish
  replicaEvents?: import('../adapters/replicaEvents').ReplicaStorageEvents
  notifications?: {
    email?: EmailDelivery
    push?: PushSender
    appUrl: () => string | undefined
    deliveries: DeliveryTracker
    unsubscribeToken: (requestId: string, email: string) => string
  }
}

/** A workspace's print reports one at a time, in this process and, with a work locker, across replicas. */
function printReportsOf(workspaceId: string, workLocker?: WorkLocker): Serial {
  const inProcess = oneAtATime()
  return (work) => inProcess(() => withWorkLease(workLocker, `print-reports:${workspaceId}`, work))
}

export async function createWorkspaceRuntime(options: WorkspaceRuntimeOptions) {
  const { rootRepository, workspace, staging, tusUploads, telemetry, invalidate, workLocker, replicaEvents } = options
  const repository = await rootRepository.scoped(workspace.id)
  const storageRevision = await repository.getSetting<string>(STORAGE_RUNTIME_REVISION_SETTING)
  const storage = await resolveStorageConfig(repository)
  const legacyCloudCleanup = await repository.getSetting<LegacyCloudStorageCleanup>(LEGACY_CLOUD_STORAGE_CLEANUP_SETTING)
  if (legacyCloudCleanup) {
    try {
      const legacy = await buildAssetStore(legacyCloudCleanup.source, repository, workspace.id, workLocker)
      await legacy.clear({ initialize: false })
      await repository.deleteSetting(LEGACY_CLOUD_STORAGE_CLEANUP_SETTING)
    } catch (error) {
      logger.warn(
        { err: error, event: 'legacy_cloud_storage_cleanup_pending', workspace_id: workspace.id },
        'legacy cloud storage cleanup will retry on startup',
      )
    }
  }
  // A marker left over from a cleanup that never completed must not fire once managed storage is
  // active again — the pending clear would delete the objects the workspace is now serving.
  if (storage.adapter !== 'managed' && (await repository.getSetting(MANAGED_STORAGE_CLEANUP_SETTING)) !== undefined) {
    try {
      const managed = buildManagedAssetStore(workspace.id, repository, workLocker)
      await managed.initialize()
      await completeManagedStorageCleanup(repository, managed)
    } catch (error) {
      logger.warn(
        { err: error, event: 'managed_storage_cleanup_pending', workspace_id: workspace.id },
        'managed storage cleanup will retry on startup',
      )
    }
  }
  const assets = await buildAssetStore(storage, repository, workspace.id, workLocker)
  const uploadStaging = assets instanceof QuotaAssetStore ? new QuotaUploadStaging(staging, assets) : staging
  const events = new RealtimeEventBus(options.publish ?? (() => false), workspace.id, replicaEvents)
  let assertAssetsMutable: () => Promise<void> = async () => undefined
  const workspaceTelemetry = withTelemetryContext(telemetry, { workspace_id: workspace.id })
  const notifications = options.notifications
  const notifier =
    notifications &&
    everyChannel([
      emailNotifier({
        appUrl: notifications.appUrl,
        deliveries: notifications.deliveries,
        mailer: () => workspaceMailer(repository, notifications.email, hostedDeployment()),
        telemetry: workspaceTelemetry,
        workspaceId: workspace.id,
        workspaceName: async () => (await rootRepository.workspaceById(workspace.id))?.name ?? workspace.name,
        branding: () => readEmailBranding(repository),
        recipientLocale: (userId) => repository.userLocale(userId),
        unsubscribeToken: notifications.unsubscribeToken,
      }),
      ...(notifications.push
        ? [
            pushNotifier({
              sender: notifications.push,
              pushTokens: (userId) => rootRepository.pushTokens(userId),
              workspaceId: workspace.id,
              telemetry: workspaceTelemetry,
              deliveries: notifications.deliveries,
              recipientLocale: (userId) => repository.userLocale(userId),
            }),
          ]
        : []),
    ])
  const service = new STLQuestService(
    repository,
    assets,
    uploadStaging,
    events,
    workspaceTelemetry,
    tusUploads,
    () => assertAssetsMutable(),
    notifier,
    serverMessages,
    printReportsOf(workspace.id, workLocker),
  )
  let storageReady = false
  let storageError: string | undefined
  let storageRecovery: Promise<boolean> | undefined
  let assetQueue: AssetGenerationQueue
  const recoverStorage = () => {
    if (storageRecovery) return storageRecovery
    // The failure handling lives OUTSIDE the lease so that a failed lease acquisition (e.g. a
    // contended recovery lease that never becomes available) degrades to the not-ready state like
    // any other recovery failure. The finally clears the memo unconditionally, so a rejected
    // acquisition can be retried instead of replaying a permanently-rejected promise.
    storageRecovery = (async () => {
      try {
        await withServerSpan('workspace.recover_storage', () =>
          withWorkLease(
            workLocker,
            `recovery:${workspace.id}`,
            async () => {
              await assets.initialize()
              await assets.writable()
              // Another instance may still be running a fresh store model copy; the sweep takes it once it sits idle.
              await service.recoverOperations(workLocker ? { copiesIdleBefore: Date.now() - STALE_MODEL_COPY_MS } : {})
              const migration = await repository.getSetting<StorageMigration>(STORAGE_MIGRATION_SETTING)
              if (migration?.state !== 'running') await runAssetMigrations(repository, assets)
              try {
                await assets.sweepTrash()
              } catch (error) {
                logger.warn({ err: error, workspaceId: workspace.id }, 'workspace storage trash cleanup failed')
              }
              storageReady = true
              storageError = undefined
              await assetQueue?.backfill()
            },
            RECOVERY_LEASE_OPTIONS,
          ),
        )
        return true
      } catch (error) {
        storageReady = false
        storageError = errorMessage(error, 'storage is unavailable')
        logger.warn({ err: error, event: 'workspace_storage_not_ready', workspace_id: workspace.id }, 'workspace storage is not ready')
        return false
      }
    })().finally(() => {
      storageRecovery = undefined
    })
    return storageRecovery
  }
  await recoverStorage()
  await repository.reconcileWorkflow()
  const assetQueueLimits = resolveAssetQueueLimits()
  assetQueue = new AssetGenerationQueue(repository, assets, events, workspaceTelemetry, {
    concurrency: assetQueueLimits.concurrency,
    sourceByteBudget: assetQueueLimits.sourceByteBudget,
    workLocker,
    storageRoom: storage.adapter === 'managed' ? () => managedStorageRoom(repository) : undefined,
    currentStorage: async () =>
      (await repository.getSetting<string>(STORAGE_RUNTIME_REVISION_SETTING)) === storageRevision &&
      (await repository.getSetting<StorageMigration>(STORAGE_MIGRATION_SETTING))?.state !== 'running',
  })
  const storageMigration = new StorageMigrationCoordinator({
    repository,
    source: assets,
    sourceConfig: storage,
    queue: assetQueue,
    buildStore: (config) => buildAssetStore(config, repository, workspace.id, workLocker),
    activate: async () => {
      events.publish('storage.changed')
      await invalidate()
    },
    telemetry: workspaceTelemetry,
    clearDestination: async (config) => {
      const destination = await buildAssetStore(config, repository, workspace.id, workLocker)
      await destination.clear({ initialize: false })
    },
    distributed: workLocker ? { workLocker, lockId: workspace.id } : undefined,
  })
  assertAssetsMutable = async () => {
    if (!(await storageRuntimeIsCurrent(repository, storageRevision))) {
      throw new Response('workspace storage changed; retry the request', { status: 503 })
    }
    await storageMigration.assertAssetsMutable()
  }
  const startStorageMigrations = async () => {
    const migration = await storageMigration.status()
    const migrationIdle = !migration || migration.state === 'completed' || migration.state === 'cancelled'
    if (workspace.id === 'legacy-workspace' && !(await repository.getSetting(LEGACY_STORAGE_NAMESPACE_SETTING)) && !migration) {
      await storageMigration.startLegacyNamespace(namespacedStorageConfig(storage, workspace.id))
    } else if (migrationIdle) {
      const canonicalCloud = canonicalCloudStorageConfig(storage)
      if (canonicalCloud) await storageMigration.startCanonicalCloudRoot(canonicalCloud)
    } else {
      await storageMigration.resume()
    }
  }
  if (storageReady && !(await storageMigration.active())) await assetQueue.backfill()
  if (storageReady) await startStorageMigrations()
  const refreshDiagnostics = () => diagnostics(repository, storage, assets)
  if (storageReady) await refreshDiagnostics()
  const autoArchive = startLeasedSweep({
    lockId: `auto-archive:${workspace.id}`,
    sweep: async () => await service.autoArchiveReadyRequests(),
    intervalMs: AUTO_ARCHIVE_INTERVAL_MS,
    workLocker,
    onError: (error, repeated) =>
      logJobFailure(error, repeated, { event: 'auto_archive_failed', workspace_id: workspace.id }, 'automatic archiving failed'),
  })
  const storageFailureRecovery = startLeasedSweep({
    lockId: `asset-storage-recovery:${workspace.id}`,
    // Storage that was unavailable at startup gets the startup recovery again, which also backfills the queue.
    sweep: async () => {
      if (storageReady) {
        for (const requestId of await service.recoverStoreModelCopies(Date.now())) await assetQueue.enqueue(requestId)
        await assetQueue.recoverStorageFailures(STORAGE_FAILURE_RECOVERY_BATCH)
        if (!(await storageMigration.active())) await assetQueue.resumePending()
      } else if (await recoverStorage()) await startStorageMigrations()
    },
    intervalMs: STORAGE_FAILURE_RECOVERY_INTERVAL_MS,
    workLocker,
    onError: (error) =>
      logger.warn(
        { err: error, event: 'asset_storage_recovery_skipped', workspace_id: workspace.id },
        'storage-failed asset generation stays failed until storage is healthy',
      ),
  })
  const plateFiles = new PlateFiles(assetQueue)
  let closed = false
  return {
    repository,
    assets,
    events,
    service,
    assetQueue,
    plateFiles,
    storageMigration,
    assertAssetsMutable: () => assertAssetsMutable(),
    storage,
    storageRevision,
    get storageReady() {
      return storageReady
    },
    get storageError() {
      return storageError
    },
    recoverStorage,
    refreshDiagnostics,
    sweepAutoArchive: autoArchive.sweepNow,
    close: async () => {
      if (closed) return
      closed = true
      await Promise.all([autoArchive.stop(), storageFailureRecovery.stop()])
      await plateFiles.close()
      await assetQueue.shutdown()
    },
  }
}

async function mapConcurrent<T, R>(items: T[], concurrency: number, operation: (item: T) => Promise<R>) {
  const results: R[] = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await operation(items[index])
      }
    }),
  )
  return results
}

type App = Awaited<ReturnType<typeof createApp>>
export type AppState = { app?: Promise<App>; workflowVersion?: string; reconciliation?: Promise<void> }

// The state lives on `globalThis`, so Vite's development module reloads reuse the running app instead of opening another.
const appKey = Symbol.for('stlquest.app')

function appState() {
  const scope = globalThis as typeof globalThis & { [appKey]?: AppState }
  return (scope[appKey] ??= {})
}

/** Starts the app, forgetting a failed start so the next call retries from scratch. */
function startApp(state: AppState) {
  const started: Promise<App> = Promise.resolve()
    .then(createApp)
    .catch((error: unknown) => {
      if (state.app === started) delete state.app
      throw error
    })
  return started
}

export function app() {
  const state = appState()
  const existing = state.app
  const running = (state.app ??= detached(() => startApp(state)))
  if (existing) {
    if (state.workflowVersion === workflowVersion) return running
    const reconciliation =
      state.reconciliation ??
      running.then(async (instance) => {
        for (const workspace of await instance.repository.listWorkspaces())
          await (await instance.repository.scoped(workspace.id)).reconcileWorkflow()
        state.workflowVersion = workflowVersion
      })
    state.reconciliation = reconciliation
    const clearReconciliation = () => {
      if (state.reconciliation === reconciliation) delete state.reconciliation
    }
    void reconciliation.then(clearReconciliation, clearReconciliation)
    return Promise.all([running, reconciliation]).then(([instance]) => instance)
  }
  void running.then(
    () => {
      state.workflowVersion = workflowVersion
    },
    () => undefined,
  )
  return running
}

/** Forgets the running app, so the next `app()` call starts a fresh one, and closes it. */
async function forgetApp() {
  const state = appState()
  const running = state.app
  delete state.app
  delete state.workflowVersion
  delete state.reconciliation
  const instance = running ? await running.catch(() => undefined) : undefined
  await instance?.close()
}

export async function resetApp() {
  await forgetApp()
  logger.info({ event: 'application_singleton_reset' }, 'application singleton reset')
}

export function resetOnRemoteStorageChange(
  events: Pick<import('../adapters/replicaEvents').ReplicaStorageEvents, 'onRemoteChange'>,
  invalidate: (workspaceId: string) => Promise<void>,
) {
  return events.onRemoteChange(invalidate)
}

export async function storageRuntimeIsCurrent(
  repository: Pick<import('../core/types').Repository, 'getSetting'>,
  revision: string | undefined,
) {
  return (await repository.getSetting<string>(STORAGE_RUNTIME_REVISION_SETTING)) === revision
}

export async function localActiveUploads(
  uploadIds: Set<string>,
  distributedPreviouslyEnabled: boolean,
  datastore: Pick<import('@tus/server').DataStore, 'getUpload'>,
) {
  if (!distributedPreviouslyEnabled) return uploadIds.size > 0
  for (const uploadId of uploadIds) {
    try {
      if (!(await datastore.getUpload(uploadId))) return true
    } catch (error) {
      if (!isNotFound(error)) throw error
      return true
    }
  }
  return false
}

/** Closes the current instance, if any; the next `app()` call creates a fresh one. Nitro's close hook calls it on shutdown. */
export async function closeApp() {
  await forgetApp()
}
