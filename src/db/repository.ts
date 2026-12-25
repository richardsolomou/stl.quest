import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  notExists,
  notInArray,
  lt,
  lte,
  max,
  ne,
  or,
  sql,
} from 'drizzle-orm'
import { isDeepStrictEqual } from 'node:util'
import type { AdminAccountDetails, AdminWorkspace } from '../core/admin'
import type {
  CopyMove,
  NewPlate,
  CopyTagEdit,
  NewPrintRequest,
  OperationPayload,
  PrintGroup,
  PrintGroupColor,
  PrintGroupItem,
  PrintRequest,
  Repository,
  RequestFilters,
  RequestQuery,
  RepeatOperation,
  CopyModelOperation,
  StoreConnectionRecord,
  Role,
  UploadOperation,
  GuestUploadOperation,
  PublicIntake,
  StorageFailedStages,
  AttachOperation,
  AssetGenerationOutcome,
  AssetGenerationStage,
  BoardConfig,
  ModelDimensions,
  PrintCharge,
  PrintType,
  PrinterProfile,
  WorkspaceRole,
  WorkspaceSummary,
  EstimateJobState,
  EstimateOutcome,
} from '../core/types'
import { stagesThatFit } from '../core/refusedAssets'
import { initialStatus, workflow } from '../core/workflow'
import { normalizeEmail } from '../core/identity'
import { chunks } from '../core/chunks'
import { printGroupCohortTakes, printGroupCohorts, printGroupNameTaken } from '../core/printGroups'
import {
  MAX_WORKSPACE_NAME_LENGTH,
  MEMBER_ACTIVITY_INTERVAL_MS,
  personalWorkspaceName,
  truncateWorkspaceName,
  workspaceAccess,
  workspaceSlug,
  type OwnedWorkspace,
} from '../core/workspaces'
import { highestStoragePlan, storagePlans, type StoragePlan } from '../core/plans'
import { ACTIVE_SUBSCRIPTION_STATUSES, BILLABLE_SUBSCRIPTION_STATUSES } from '../core/subscription'
import { automaticallyAssignedPrinter, outstandingCopies } from '../core/printers'
import { normalizeBoardConfig } from '../core/visibility'
import { activeItems, type InventoryItems, type InventoryKind, type UsageInventoryKind } from '../core/inventory'
import type { QuotingPreset } from '../core/quotingPresets'
import {
  ESTIMATE_CANDIDATE_LIMIT,
  type EstimateCandidate,
  type EstimateClaim,
  type EstimateJob,
  type EstimateJobCount,
} from '../core/slicerEstimates'
import type { Consumable } from '../core/consumables'
import type { Store } from '../core/stores'
import { deletedItemKind, keepsDeletedName, NO_REFERENCES, withoutSupply, type InventoryReferences } from '../core/inventoryDeletion'
import type { ApiToken, ApiTokenScope } from '../core/apiTokens'
import type { SpoolmanChange, SpoolmanLink, SpoolmanSpool } from '../core/spoolman'
import type { SpoolmanRestock, SpoolmanRestockResult } from '../core/spoolmanRestocks'
import type { PendingOrder, ReceivedOrder } from '../core/orders/pendingOrders'
import type {
  RequestStoreOrder,
  StoreConnectionView,
  StoreModelView,
  StoreOrder,
  StoreProductLink,
  StoreProductView,
} from '../core/storeOrders'
import { QuantityEditRefused, requestAssetPaths, requestKeepsAsset } from '../core/request'
import {
  PUBLIC_SUBMISSION_WINDOW_MS,
  type GuestUpload,
  type GuestUploadMeasurement,
  type GuestUploadReservation,
  type PublicAdmission,
} from '../core/requestForm'
import { supportsDatabaseBackup, type DatabaseBackend } from './backend'
import type { MigrationLog } from './dataMigrations/types'
import { SQLiteBackend } from './backends/sqlite'
import { configuredDatabaseBackend } from './config'
import type { STLQuestDatabase } from './connection'
import {
  account as authAccount,
  apiTokens,
  assetGenerationJobs,
  assetMigrations,
  deploymentSettings,
  estimateJobs,
  guestEstimates,
  guestUploads,
  invites,
  member,
  memberNotificationPreferences,
  operations,
  organization,
  pendingOrders,
  printGroupItems,
  printGroups,
  requests,
  requestStatuses,
  requestStageEmails,
  session as authSession,
  settings,
  spoolmanConnections,
  spoolmanLinks,
  spoolmanRestocks,
  spoolmanSpools,
  storeConnections,
  storeOrderLines,
  storeProductLinks,
  uploadSessions,
  usageEvents,
  webhookDeliveries,
  webhookEndpoints,
  webhookOutbox,
  plateItems,
  plates,
  printJobs,
  printers,
  pushDevice,
  quotingPresets,
  consumables,
  copyStageChanges,
  equipment,
  managedStorageAccounts,
  managedStorageUsage,
  managedStorageEntitlements,
  subscription,
  user,
  userOnboarding,
  workspaceOnboarding,
} from './schema'
import { notificationPreferences, type NotificationKind } from '../core/notifications'
import { PUSH_DEVICES_PER_USER } from '../core/pushDevices'
import { messagesFor, type Messages } from '../core/i18n'
import { isLocale, type Locale } from '../core/i18n/locales'
import { normalizeOnboardingTasks, onboardingTaskScope, type OnboardingProgress } from '../core/onboarding'
import {
  mapAssetGenerationJob,
  mapInvite,
  mapPendingOrder,
  mapPlate,
  mapPrintJob,
  mapRequest,
  mapStoreProductLink,
  mapUsageEvent,
  mapUserIdentity,
  parseOperationPayload,
  type RequestRow,
} from './repository/mappers'
import type { MaintenanceTotals } from '../core/maintenance'
import { MAX_USAGE_LIST, type UsageEvent, type UsageFilters } from '../core/usage'
import type { CopyStageChange } from '../core/report'
import type { PriceCalculatorCurrency } from '../core/priceCalculator'
import type { Plate, PlateItem, PlateMaterialUse, PlateRecording, PlateRunStage } from '../core/plates'
import { MAX_PRINT_JOBS, type PrintJob, type PrintJobChanges, type PrintSkips } from '../core/printJobs'
import { estimateJob, estimateRequest, estimateRequestColumns, guestEstimate } from './repository/estimates'
import { inventoryColumns, inventoryItem, inventoryTables } from './repository/inventory'
import { requestConditions, requestOrderBy, requestSelection, type RequestFilterOptions } from './repository/requestQuery'
import { newTrackingToken, type RequestContact } from '../core/tracking'
import type { StageEmail } from '../core/stageEmails'
import {
  copyMoveEvents,
  plateMoveEvent,
  requestDeletedEvent,
  requestEvent,
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_TEST_EVENT_TYPE,
  type WebhookDeliveryLogEntry,
  type WebhookEventData,
  type WebhookEventType,
  type WebhookSentType,
  type WebhookTestData,
  webhookSwitchOffDue,
} from '../core/webhooks'
import {
  mapWebhookEndpoint,
  webhookEndpointEvents,
  type DueWebhookDelivery,
  type WebhookAttemptRecord,
  type WebhookDestination,
} from './repository/webhooks'

type DatabaseTransaction = Parameters<Parameters<STLQuestDatabase['transaction']>[0]>[0]
type DatabaseExecutor = STLQuestDatabase | DatabaseTransaction
// The request column each generation stage records its asset in; geometry's is the mesh a CAD model is tessellated into.
const assetPathColumn = { geometry: 'meshPath', thumbnail: 'thumbnailPath', preview: 'previewPath' } as const satisfies Record<
  AssetGenerationStage,
  keyof typeof requests.$inferInsert
>

/** A stage sent back to pending keeps nothing of its last outcome, whose size may be that of a model since replaced. */
const requeuedAssetJob = {
  status: 'pending',
  error: null,
  failureKind: null,
  requiredBytes: null,
  startedAt: null,
  finishedAt: null,
} as const satisfies Partial<typeof assetGenerationJobs.$inferInsert>

const silentLog: MigrationLog = { info: () => undefined, warn: () => undefined }
/** Any inventory table, for queries that touch only the columns they share. */
type InventoryTable = typeof printers
const MANAGED_STORAGE_DELETION_QUEUE = 'managed-storage-deletion-queue'
const MANAGED_STORAGE_HOLDER_ATTEMPTS = 5
const USAGE_INSERT_BATCH = 500
/** Store order lines inserted per statement, well under either dialect's limit on bound parameters. */
const STORE_LINES_PER_STATEMENT = 500
/** Estimate claims given up per statement, for the same limit: a scan gathers them from every page it reads. */
const ABANDONED_CLAIMS_PER_STATEMENT = 500
/** Requests whose estimate rows are read per statement, for the same limit. */
const ESTIMATE_JOBS_PER_READ = 500
/** The usage-event column that names an item of each kind. */
const usageInventoryFields = { printers: 'printerId', equipment: 'equipmentId', consumables: 'consumableId' } as const
const UNRECORDED_PLATE = {
  transactionId: null,
  source: null,
  method: null,
  unit: null,
  minutes: null,
  otherAmount: null,
  overheadAmount: null,
  recordedAt: null,
}

class ManagedStorageHolderMoved extends Error {}

function parseOnboardingTasks(value: string) {
  try {
    const parsed: unknown = JSON.parse(value)
    return normalizeOnboardingTasks(Array.isArray(parsed) ? parsed.filter((task): task is string => typeof task === 'string') : [])
  } catch {
    return []
  }
}

function onboardingTasksForScope(tasks: string[], scope: 'user' | 'workspace') {
  return normalizeOnboardingTasks(tasks).filter((task) => onboardingTaskScope(task) === scope)
}

function claimableInvite(tokenHash: string, now: number, email: string) {
  return and(
    eq(invites.tokenHash, tokenHash),
    isNull(invites.usedAt),
    gt(invites.expiresAt, now),
    or(isNull(invites.recipientEmail), eq(invites.recipientEmail, normalizeEmail(email))),
  )
}

export class DrizzleRepository implements Repository {
  readonly database: STLQuestDatabase
  readonly workspaceId?: string
  private readonly backend: DatabaseBackend<STLQuestDatabase>
  private resolvedWorkspaceId?: string

  private constructor(
    database: STLQuestDatabase | DatabaseBackend<STLQuestDatabase>,
    options: { workspaceId?: string; initialize?: boolean; ownsDatabase?: boolean } = {},
  ) {
    this.backend = 'database' in database ? database : new SQLiteBackend(database, options.ownsDatabase)
    this.database = this.backend.database
    this.workspaceId = options.workspaceId
    this.resolvedWorkspaceId = options.workspaceId
  }

  static async create(
    database: STLQuestDatabase | DatabaseBackend<STLQuestDatabase>,
    options: {
      workspaceId?: string
      initialize?: boolean
      ownsDatabase?: boolean
      log?: MigrationLog
      beforeMigrations?: (unmigrated: DrizzleRepository) => Promise<void>
    } = {},
  ) {
    const repository = new DrizzleRepository(database, options)
    if (options.initialize !== false) {
      await options.beforeMigrations?.(repository)
      await repository.backend.initialize(options.log ?? silentLog)
      await repository.shortenLongWorkspaceNames()
      await repository.backfillAutomaticPrinterAssignments()
    }
    return repository
  }

  /** `beforeMigrations` gets the database as an earlier release left it, which may have no tables at all. */
  static async open(file?: string, log?: MigrationLog, beforeMigrations?: (unmigrated: DrizzleRepository) => Promise<void>) {
    return DrizzleRepository.create(file ? SQLiteBackend.open(file) : configuredDatabaseBackend(), { log, beforeMigrations })
  }

  async scoped(workspaceId: string) {
    return new DrizzleRepository(this.backend.shared(), { workspaceId, initialize: false })
  }

  private async workspace() {
    if (this.resolvedWorkspaceId) return this.resolvedWorkspaceId
    const existing = (await this.database.select({ id: organization.id }).from(organization).orderBy(organization.createdAt).limit(1).get())
      ?.id
    if (existing) return (this.resolvedWorkspaceId = existing)
    if (process.env.NODE_ENV !== 'test') throw new Error('workspace-scoped repository required')
    const id = 'test-workspace'
    await this.database
      .insert(organization)
      .values({ id, name: 'Test workspace', slug: id, createdAt: new Date() })
      .onConflictDoNothing()
      .run()
    return (this.resolvedWorkspaceId = id)
  }

  async close() {
    await this.backend.close()
  }

  async databaseInfo() {
    return this.backend.info()
  }

  maintain() {
    return this.backend.maintain()
  }

  async backup(destination: string) {
    if (!supportsDatabaseBackup(this.backend)) throw new Error('database backups are not available for this backend')
    return this.backend.backup(destination)
  }

  async listRequests() {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select(requestSelection)
      .from(requests)
      .leftJoin(user, eq(user.id, requests.ownerUserId))
      .where(eq(requests.workspaceId, workspaceId))
      .orderBy(desc(requests.createdAt))
      .all()
    return await this.hydrateRows(rows)
  }

  async hasRequests() {
    const workspaceId = await this.workspace()
    return (
      (await this.database.select({ id: requests.id }).from(requests).where(eq(requests.workspaceId, workspaceId)).limit(1).get()) !==
      undefined
    )
  }

  async queryRequests(query: RequestQuery = {}) {
    const filters = query.filters ?? {}
    const rows = await this.database
      .select(requestSelection)
      .from(requests)
      .leftJoin(user, eq(user.id, requests.ownerUserId))
      .where(await this.requestConditions(filters, query))
      .orderBy(...requestOrderBy(filters.sort))
      .all()

    const requesters = await this.database
      .select({ value: user.id, label: user.name, count: count() })
      .from(requests)
      // A contact is not a member to filter by, so only members' requests make the requester list.
      .innerJoin(user, eq(user.id, requests.ownerUserId))
      .where(await this.requestConditions(filters, query, { omitRequester: true }))
      .groupBy(user.id, user.name)
      .orderBy(sql`lower(${user.name})`, user.id)
      .all()

    const available = await this.database
      .select({ count: count() })
      .from(requests)
      .leftJoin(user, eq(user.id, requests.ownerUserId))
      .where(await this.requestConditions({}, query, { includeOwner: false }))
      .get()

    return {
      requests: await this.hydrateRows(rows),
      facets: {
        requesters,
        total: rows.length,
        available: available?.count ?? 0,
      },
    }
  }

  async getRequest(id: string) {
    return await this.getRequestFrom(this.database, id)
  }

  async listGroups(): Promise<PrintGroup[]> {
    const workspaceId = await this.workspace()
    const groups = await this.database
      .select()
      .from(printGroups)
      .where(eq(printGroups.workspaceId, workspaceId))
      .orderBy(printGroups.createdAt, printGroups.id)
      .all()
    const items = await this.database.select().from(printGroupItems).where(eq(printGroupItems.workspaceId, workspaceId)).all()
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      color: group.color,
      parentId: group.parentId ?? undefined,
      status: group.statusId,
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
      items: items
        .filter((item) => item.groupId === group.id)
        .sort((left, right) => left.sortOrder - right.sortOrder)
        .map((item) => ({ requestId: item.requestId, status: item.statusId, count: item.quantity, order: item.sortOrder })),
    }))
  }

  async getGroup(id: string) {
    return (await this.listGroups()).find((group) => group.id === id)
  }

  async createGroup(
    name: string,
    status: string,
    color: PrintGroupColor,
    items: Omit<PrintGroupItem, 'order' | 'status'>[],
    parentId?: string,
  ) {
    const id = crypto.randomUUID()
    const workspaceId = await this.workspace()
    const now = Date.now()
    await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      await this.requireUnusedGroupName(tx, workspaceId, name, parentId ?? null)
      if (parentId) {
        const parent = await tx
          .select({ id: printGroups.id })
          .from(printGroups)
          .where(and(eq(printGroups.workspaceId, workspaceId), eq(printGroups.id, parentId)))
          .get()
        if (!parent) throw new Response('tag parent not found', { status: 404 })
      }
      await tx
        .insert(printGroups)
        .values({ id, workspaceId, name, color, parentId, statusId: status, createdAt: now, updatedAt: now })
        .run()
      if (items.length > 0) {
        await tx
          .insert(printGroupItems)
          .values(
            items.map((item, order) => ({
              workspaceId,
              groupId: id,
              requestId: item.requestId,
              statusId: status,
              quantity: item.count,
              sortOrder: order,
            })),
          )
          .run()
      }
    })
    return id
  }

  async updateGroup(id: string, fields: { name?: string; color?: PrintGroupColor; parentId?: string | null }) {
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      if (fields.name !== undefined || fields.parentId !== undefined) {
        await this.lockWorkspace(tx, workspaceId)
        if (fields.parentId) await this.requireTagParent(tx, workspaceId, id, fields.parentId)
        const current = await tx
          .select({ name: printGroups.name, parentId: printGroups.parentId })
          .from(printGroups)
          .where(and(eq(printGroups.workspaceId, workspaceId), eq(printGroups.id, id)))
          .get()
        if (current) {
          const name = fields.name ?? current.name
          const parentId = (fields.parentId === undefined ? current.parentId : fields.parentId) ?? null
          if (name !== current.name || parentId !== (current.parentId ?? null))
            await this.requireUnusedGroupName(tx, workspaceId, name, parentId, id)
        }
      }
      const changed = (
        await tx
          .update(printGroups)
          .set({ ...fields, updatedAt: Date.now() })
          .where(and(eq(printGroups.workspaceId, workspaceId), eq(printGroups.id, id)))
          .run()
      ).changes
      if (changed !== 1) throw new Response('tag not found', { status: 404 })
    })
  }

  /** Reserves the workspace's next `amount` request numbers and returns the highest; the update also takes the workspace lock. */
  private async takeRequestNumbers(tx: DatabaseExecutor, workspaceId: string, amount: number) {
    const row = await tx
      .update(organization)
      .set({ lastRequestNumber: sql`${organization.lastRequestNumber} + ${amount}` })
      .where(eq(organization.id, workspaceId))
      .returning({ last: organization.lastRequestNumber })
      .get()
    if (!row) throw new Response('workspace not found', { status: 404 })
    return row.last
  }

  /** A no-op write on the workspace row serializes concurrent changes to its tags or inventory, so two cannot both pass the checks that follow. */
  private async lockWorkspace(tx: DatabaseExecutor, workspaceId: string) {
    await tx
      .update(organization)
      .set({ name: sql`${organization.name}` })
      .where(eq(organization.id, workspaceId))
      .run()
  }

  /** Rejects a parent that is missing or would put the tag inside its own branch; call under `lockWorkspace`. */
  private async requireTagParent(tx: DatabaseExecutor, workspaceId: string, id: string, parentId: string) {
    const parents = new Map(
      (
        await tx
          .select({ id: printGroups.id, parentId: printGroups.parentId })
          .from(printGroups)
          .where(eq(printGroups.workspaceId, workspaceId))
          .all()
      ).map((group) => [group.id, group.parentId]),
    )
    if (!parents.has(parentId)) throw new Response('tag parent not found', { status: 404 })
    // Stops at a loop that is already stored rather than walking it forever under the lock.
    const seen = new Set<string>()
    for (let ancestor: string | null | undefined = parentId; ancestor && !seen.has(ancestor); ancestor = parents.get(ancestor)) {
      if (ancestor === id) throw new Response('invalid tag parent', { status: 409 })
      seen.add(ancestor)
    }
  }

  /** Sibling names are unique because tags are shown by full path; checked under `lockWorkspace` rather than by a unique index so tags that already share a name stay editable. */
  private async requireUnusedGroupName(
    tx: DatabaseExecutor,
    workspaceId: string,
    name: string,
    parentId: string | null,
    exceptId?: string,
  ) {
    const groups = await tx
      .select({ id: printGroups.id, name: printGroups.name })
      .from(printGroups)
      .where(and(eq(printGroups.workspaceId, workspaceId), parentId ? eq(printGroups.parentId, parentId) : isNull(printGroups.parentId)))
      .all()
    if (printGroupNameTaken(groups, name, exceptId)) throw new Response('another tag already uses this name', { status: 409 })
  }

  async updateCopyTags(
    { addTagIds, removeTagIds, items }: Omit<CopyTagEdit, 'createTagName'>,
    createTag?: { name: string; color: PrintGroupColor },
  ) {
    const workspaceId = await this.workspace()
    const createdTagId = createTag ? crypto.randomUUID() : undefined
    const addedTagIds = createdTagId ? [...addTagIds, createdTagId] : addTagIds
    await this.database.transaction(async (tx) => {
      const tagIds = [...addTagIds, ...removeTagIds]
      if (tagIds.length > 0) {
        const found = await tx
          .select({ id: printGroups.id })
          .from(printGroups)
          .where(and(eq(printGroups.workspaceId, workspaceId), inArray(printGroups.id, tagIds)))
          .all()
        if (found.length !== new Set(tagIds).size) throw new Response('tag not found', { status: 404 })
      }
      if (createTag && createdTagId) {
        await this.lockWorkspace(tx, workspaceId)
        await this.requireUnusedGroupName(tx, workspaceId, createTag.name, null)
        const now = Date.now()
        await tx
          .insert(printGroups)
          .values({ id: createdTagId, workspaceId, ...createTag, statusId: items[0].status, createdAt: now, updatedAt: now })
          .run()
      }
      for (const item of items) {
        const available = await tx
          .select({ quantity: requestStatuses.quantity })
          .from(requestStatuses)
          .where(
            and(
              eq(requestStatuses.workspaceId, workspaceId),
              eq(requestStatuses.requestId, item.requestId),
              eq(requestStatuses.statusId, item.status),
            ),
          )
          .get()
        if (!available || available.quantity < item.count) throw new Response('invalid tag assignment', { status: 409 })
        if (removeTagIds.length > 0) {
          const tagged = and(
            eq(printGroupItems.workspaceId, workspaceId),
            inArray(printGroupItems.groupId, removeTagIds),
            eq(printGroupItems.requestId, item.requestId),
            eq(printGroupItems.statusId, item.status),
          )
          await tx
            .delete(printGroupItems)
            .where(and(tagged, lte(printGroupItems.quantity, item.count)))
            .run()
          await tx
            .update(printGroupItems)
            .set({ quantity: sql`${printGroupItems.quantity} - ${item.count}` })
            .where(tagged)
            .run()
        }
        for (const groupId of addedTagIds) {
          await tx
            .insert(printGroupItems)
            .values({ workspaceId, groupId, requestId: item.requestId, statusId: item.status, quantity: item.count, sortOrder: 0 })
            .onConflictDoUpdate({
              target: [printGroupItems.workspaceId, printGroupItems.groupId, printGroupItems.requestId, printGroupItems.statusId],
              set: {
                quantity: sql`CASE WHEN ${printGroupItems.quantity} + ${item.count} < ${available.quantity} THEN ${printGroupItems.quantity} + ${item.count} ELSE ${available.quantity} END`,
              },
            })
            .run()
        }
      }
    })
    return createdTagId
  }

  async deleteGroup(id: string) {
    const changed = (
      await this.database
        .delete(printGroups)
        .where(and(eq(printGroups.workspaceId, await this.workspace()), eq(printGroups.id, id)))
        .run()
    ).changes
    if (changed !== 1) throw new Response('group not found', { status: 404 })
  }

  async reorderGroupItem(groupId: string, status: string, requestId: string, targetRequestId: string, edge: 'before' | 'after') {
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      const items = await tx
        .select({ requestId: printGroupItems.requestId })
        .from(printGroupItems)
        .where(
          and(eq(printGroupItems.workspaceId, workspaceId), eq(printGroupItems.groupId, groupId), eq(printGroupItems.statusId, status)),
        )
        .orderBy(printGroupItems.sortOrder)
        .all()
      const sourceIndex = items.findIndex((item) => item.requestId === requestId)
      if (sourceIndex < 0 || !items.some((item) => item.requestId === targetRequestId)) {
        throw new Response('invalid group item reorder', { status: 409 })
      }
      const [source] = items.splice(sourceIndex, 1)
      const targetIndex = items.findIndex((item) => item.requestId === targetRequestId)
      items.splice(targetIndex + (edge === 'after' ? 1 : 0), 0, source)
      for (const [sortOrder, item] of items.entries()) {
        await tx
          .update(printGroupItems)
          .set({ sortOrder })
          .where(
            and(
              eq(printGroupItems.workspaceId, workspaceId),
              eq(printGroupItems.groupId, groupId),
              eq(printGroupItems.requestId, item.requestId),
              eq(printGroupItems.statusId, status),
            ),
          )
          .run()
      }
    })
  }

  /** Moves every card carrying the tag in `from`, with all the tags those cards carry; `inputs` name each print's tagged copies. */
  async moveGroup(id: string, from: string, to: string, inputs: CopyMove[]) {
    await this.database.transaction(async (tx) => {
      const workspaceId = await this.workspace()
      const group = await tx
        .select({ id: printGroups.id, status: printGroups.statusId })
        .from(printGroups)
        .where(and(eq(printGroups.workspaceId, workspaceId), eq(printGroups.id, id)))
        .get()
      if (!group) throw new Response('group not found', { status: 404 })
      if (inputs.some((input) => input.from !== from || input.to !== to)) {
        throw new Response('invalid group move', { status: 409 })
      }
      const moves: CopyMove[] = []
      for (const input of inputs) {
        const { quantity, tags } = await this.stageTags(tx, input.id, from)
        if (tags.find((tag) => tag.id === id)?.count !== input.count) throw new Response('invalid group move', { status: 409 })
        for (const cohort of printGroupCohorts(quantity, tags)) {
          if (cohort.tags.some((tag) => tag.id === id))
            moves.push({ ...input, count: cohort.count, tagIds: cohort.tags.map((tag) => tag.id) })
        }
      }
      await this.moveCards(tx, moves, 'invalid group move')
      await tx
        .update(printGroups)
        .set({ ...(group.status === from ? { statusId: to } : {}), updatedAt: Date.now() })
        .where(and(eq(printGroups.workspaceId, workspaceId), eq(printGroups.id, id)))
        .run()
    })
  }

  private async getRequestFrom(database: DatabaseExecutor, id: string) {
    const workspaceId = await this.workspace()
    const row = await database
      .select(requestSelection)
      .from(requests)
      .leftJoin(user, eq(user.id, requests.ownerUserId))
      .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id)))
      .get()
    return row ? await this.hydrate(database, row) : undefined
  }

  async createRequest(request: NewPrintRequest) {
    const id = crypto.randomUUID()
    await this.workspace()
    await this.database.transaction(async (tx) => await this.insertRequest(tx, id, request))
    return id
  }

  /** At the limit, sessions that have not been touched since before `idleBefore` are released, oldest first. */
  async createUploadSession(uploadId: string, ownerId: string, expiresAt: number, maxIncomplete: number, idleBefore?: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const existing = await tx
        .select({ ownerId: uploadSessions.ownerId, completedRequestId: uploadSessions.completedRequestId })
        .from(uploadSessions)
        .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
        .get()
      if (existing) {
        if (existing.ownerId !== ownerId) throw new Response('upload id belongs to another user', { status: 409 })
        await tx
          .update(uploadSessions)
          .set({ expiresAt })
          .where(
            and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId), isNull(uploadSessions.completedRequestId)),
          )
          .run()
        return { fresh: false, completedRequestId: existing.completedRequestId ?? undefined }
      }
      const incomplete = and(
        eq(uploadSessions.ownerId, ownerId),
        eq(uploadSessions.workspaceId, workspaceId),
        isNull(uploadSessions.completedRequestId),
        gt(uploadSessions.bytes, 0),
        gt(uploadSessions.expiresAt, Date.now()),
      )
      const excess = ((await tx.select({ count: count() }).from(uploadSessions).where(incomplete).get())?.count ?? 0) - maxIncomplete + 1
      if (excess > 0) {
        const idle =
          idleBefore === undefined
            ? []
            : await tx
                .select({ id: uploadSessions.id })
                .from(uploadSessions)
                .where(and(incomplete, lt(uploadSessions.expiresAt, idleBefore), eq(uploadSessions.finalizingBytes, 0)))
                .orderBy(asc(uploadSessions.expiresAt))
                .limit(excess)
                .all()
        if (idle.length < excess) {
          throw new Response('too many incomplete uploads', { status: 429, statusText: 'too many incomplete uploads' })
        }
        await tx
          .update(uploadSessions)
          .set({ expiresAt: Date.now(), bytes: 0 })
          .where(
            and(
              eq(uploadSessions.workspaceId, workspaceId),
              eq(uploadSessions.finalizingBytes, 0),
              lt(uploadSessions.expiresAt, idleBefore!),
              inArray(
                uploadSessions.id,
                idle.map(({ id }) => id),
              ),
            ),
          )
          .run()
      }
      await tx.insert(uploadSessions).values({ id: uploadId, workspaceId, ownerId, expiresAt }).run()
      return { fresh: true }
    })
  }

  async reserveUpload(
    uploadId: string,
    ownerId: string,
    bytes: number,
    expiresAt: number,
    limits: { count: number; bytes: number; managedBytes?: number },
  ) {
    const workspaceId = await this.workspace()
    return await this.managedStorageTransaction(async (tx) => {
      const session = await tx
        .select()
        .from(uploadSessions)
        .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
        .get()
      if (!session || session.ownerId !== ownerId || session.completedRequestId) return false
      const managedOwnerId = limits.managedBytes === undefined ? undefined : await this.lockManagedStorageHolder(tx)
      if (limits.managedBytes !== undefined && !managedOwnerId) throw new Error('managed storage entitlement is missing')
      const usage = (await tx
        .select({ count: count(), bytes: sql<number>`coalesce(sum(${uploadSessions.bytes}),0)` })
        .from(uploadSessions)
        .where(
          and(
            eq(uploadSessions.ownerId, ownerId),
            eq(uploadSessions.workspaceId, workspaceId),
            isNull(uploadSessions.completedRequestId),
            gt(uploadSessions.bytes, 0),
            gt(uploadSessions.expiresAt, Date.now()),
          ),
        )
        .get()) ?? { count: 0, bytes: 0 }
      const nextCount = usage.count + (session.bytes > 0 ? 0 : 1)
      const managedUploads = managedOwnerId ? await this.managedUploadBytes(tx, managedOwnerId, Date.now()) : 0
      const managedUsage = managedOwnerId
        ? ((await tx
            .select({ bytes: managedStorageAccounts.persistedBytes, reserved: managedStorageAccounts.assetReservedBytes })
            .from(managedStorageAccounts)
            .where(eq(managedStorageAccounts.ownerId, managedOwnerId))
            .get()) ?? { bytes: 0, reserved: 0 })
        : { bytes: 0, reserved: 0 }
      if (
        nextCount > limits.count ||
        usage.bytes - session.bytes + bytes > limits.bytes ||
        (limits.managedBytes !== undefined &&
          managedUsage.bytes + managedUsage.reserved + managedUploads - session.bytes + bytes > limits.managedBytes)
      ) {
        if (session.bytes === 0)
          await tx
            .delete(uploadSessions)
            .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
            .run()
        return false
      }
      await tx
        .update(uploadSessions)
        .set({ bytes, expiresAt })
        .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
        .run()
      return true
    })
  }

  async expireUploads(now: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const expired = and(
        eq(uploadSessions.workspaceId, workspaceId),
        isNull(uploadSessions.completedRequestId),
        lte(uploadSessions.expiresAt, now),
        eq(uploadSessions.finalizingBytes, 0),
      )
      const ids = (await tx.select({ id: uploadSessions.id }).from(uploadSessions).where(expired).all()).map(({ id }) => id)
      await tx.delete(uploadSessions).where(expired).run()
      return ids
    })
  }

  async reserveGuestUpload(
    upload: Omit<GuestUpload, 'measurement'> & { client: string },
    limits: { uploads: number; bytes: number; perClient: number },
  ): Promise<GuestUploadReservation> {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      // Concurrent uploads to one workspace take turns, so each sees the others' rows before it counts against the caps.
      await this.lockWorkspace(tx, workspaceId)
      const unexpired = and(eq(guestUploads.workspaceId, workspaceId), gt(guestUploads.expiresAt, upload.createdAt))
      const held = (await tx
        .select({ count: count(), bytes: sql<number>`coalesce(sum(${guestUploads.bytes}),0)`.mapWith(Number) })
        .from(guestUploads)
        .where(unexpired)
        .get()) ?? { count: 0, bytes: 0 }
      if (held.count + 1 > limits.uploads || held.bytes + upload.bytes > limits.bytes) return 'workspaceFull'
      const byClient = (await tx
        .select({ count: count() })
        .from(guestUploads)
        .where(and(unexpired, eq(guestUploads.client, upload.client)))
        .get()) ?? { count: 0 }
      if (byClient.count + 1 > limits.perClient) return 'clientFull'
      await tx
        .insert(guestUploads)
        .values({
          id: upload.id,
          workspaceId,
          fileName: upload.fileName,
          client: upload.client,
          bytes: upload.bytes,
          createdAt: upload.createdAt,
          expiresAt: upload.expiresAt,
        })
        .run()
      return 'reserved'
    })
  }

  async keepGuestUploadAlive(id: string, now: number, expiresAt: number) {
    const workspaceId = await this.workspace()
    const current = and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, id), gt(guestUploads.expiresAt, now))
    return await this.database.transaction(async (tx) => {
      const row = await tx
        .select({ widthMm: guestUploads.widthMm, expiresAt: guestUploads.expiresAt })
        .from(guestUploads)
        .where(current)
        .get()
      if (!row) return false
      // Never sooner: a finished upload waiting to be measured holds a longer expiry than a retry's idle window.
      if (row.widthMm === null && expiresAt > row.expiresAt) await tx.update(guestUploads).set({ expiresAt }).where(current).run()
      return true
    })
  }

  async measureGuestUpload(id: string, measurement: GuestUploadMeasurement, now: number, expiresAt: number) {
    const workspaceId = await this.workspace()
    const updated = await this.database
      .update(guestUploads)
      .set({
        expiresAt,
        widthMm: measurement.dimensions.widthMm,
        depthMm: measurement.dimensions.depthMm,
        heightMm: measurement.dimensions.heightMm,
        volumeMm3: measurement.volumeMm3 ?? null,
        surfaceAreaMm2: measurement.surfaceAreaMm2 ?? null,
      })
      .where(and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, id), gt(guestUploads.expiresAt, now)))
      .returning({ id: guestUploads.id })
      .all()
    return updated.length > 0
  }

  async guestUpload(id: string, now: number): Promise<GuestUpload | undefined> {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select()
      .from(guestUploads)
      .where(and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, id), gt(guestUploads.expiresAt, now)))
      .get()
    if (!row) return undefined
    const measured = row.widthMm !== null && row.depthMm !== null && row.heightMm !== null
    return {
      id: row.id,
      fileName: row.fileName,
      bytes: row.bytes,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      ...(measured
        ? {
            measurement: {
              dimensions: { widthMm: row.widthMm!, depthMm: row.depthMm!, heightMm: row.heightMm! },
              ...(row.volumeMm3 === null ? {} : { volumeMm3: row.volumeMm3 }),
              ...(row.surfaceAreaMm2 === null ? {} : { surfaceAreaMm2: row.surfaceAreaMm2 }),
            },
          }
        : {}),
    }
  }

  async removeGuestUpload(id: string) {
    const workspaceId = await this.workspace()
    await this.database
      .delete(guestUploads)
      .where(and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, id)))
      .run()
  }

  async expireGuestUploads(now: number) {
    const workspaceId = await this.workspace()
    const expired = and(eq(guestUploads.workspaceId, workspaceId), lte(guestUploads.expiresAt, now))
    return await this.database.transaction(async (tx) => {
      const ids = (await tx.select({ id: guestUploads.id }).from(guestUploads).where(expired).all()).map(({ id }) => id)
      await tx.delete(guestUploads).where(expired).run()
      return ids
    })
  }
  async publicAdmission(email: string, now: number, dailyLimit: number) {
    return await this.publicAdmissionIn(this.database, await this.workspace(), email, now, dailyLimit)
  }

  async createPublicRequest(
    request: NewPrintRequest & { publicIntake: PublicIntake; contact: RequestContact },
    now: number,
    dailyLimit: number,
  ) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      // Concurrent submissions take turns, so each counts the others before the daily limit and the confirmation rule.
      await this.lockWorkspace(tx, workspaceId)
      const admission = await this.publicAdmissionIn(tx, workspaceId, request.contact.email, now, dailyLimit)
      if (admission.status !== 'admitted') return admission
      const id = crypto.randomUUID()
      await this.insertRequest(tx, id, await this.withStoredInventory(tx, request))
      return { status: 'created' as const, id }
    })
  }

  async beginGuestUploadOperation(id: string, payload: GuestUploadOperation, now: number, dailyLimit: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const claimed = and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, payload.uploadId), gt(guestUploads.expiresAt, now))
      const upload = await tx.select({ widthMm: guestUploads.widthMm }).from(guestUploads).where(claimed).get()
      if (!upload || upload.widthMm === null) return { status: 'expired' as const }
      const email = payload.request.contact?.email
      if (!email) throw new Error('a public request needs a contact')
      const admission = await this.publicAdmissionIn(tx, workspaceId, email, now, dailyLimit)
      if (admission.status !== 'admitted') return admission
      // The upload leaves the guest uploads here, so the expiry sweep no longer removes its file; the journal owns it now.
      await tx.delete(guestUploads).where(claimed).run()
      await tx
        .insert(operations)
        .values({
          id,
          workspaceId,
          kind: 'guestUpload',
          requestId: payload.requestId,
          uploadId: payload.uploadId,
          payloadJson: JSON.stringify(payload),
          state: 'prepared',
          createdAt: now,
          updatedAt: now,
        })
        .run()
      return { status: 'begun' as const }
    })
  }

  async completeGuestUploadOperation(id: string, { forgetConfirmation = false } = {}) {
    return await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'guestUpload')
      if (!operation) throw new Error('guest upload operation is missing')
      const { requestId, request, destinationPath } = operation.payload
      if (operation.state === 'committed') return requestId
      const publicIntake = forgetConfirmation ? { quote: request.publicIntake.quote } : request.publicIntake
      await this.insertRequest(tx, requestId, {
        ...(await this.withStoredInventory(tx, request)),
        publicIntake,
        filePath: destinationPath,
      })
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
      return requestId
    })
  }

  async confirmPublicRequest(tokenHash: string, now: number) {
    const confirmed = await this.database
      .update(requests)
      .set({ confirmationTokenHash: null, contactConfirmedAt: now })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.confirmationTokenHash, tokenHash)))
      .returning({ id: requests.id })
      .all()
    return confirmed[0]?.id
  }

  async forgetPublicConfirmation(requestId: string) {
    await this.database
      .update(requests)
      .set({ confirmationTokenHash: null })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, requestId)))
      .run()
  }

  /**
   * Counts the workspace's public requests of the last day and its public submissions still in the journal against the
   * daily limit, then refuses an address with an open request still waiting on its confirmation link, whether or not the
   * address confirmed another before. A request whose email never went out keeps no token hash, so it holds nothing.
   */
  private async publicAdmissionIn(
    db: DatabaseExecutor,
    workspaceId: string,
    email: string,
    now: number,
    dailyLimit: number,
  ): Promise<PublicAdmission> {
    const pending = (
      await db
        .select({ payloadJson: operations.payloadJson })
        .from(operations)
        .where(and(eq(operations.workspaceId, workspaceId), eq(operations.kind, 'guestUpload'), ne(operations.state, 'committed')))
        .all()
    ).map(({ payloadJson }) => parseOperationPayload(payloadJson) as GuestUploadOperation)
    const fromForm = and(eq(requests.workspaceId, workspaceId), eq(requests.intake, 'public_form'))
    const recent =
      (
        await db
          .select({ count: count() })
          .from(requests)
          .where(and(fromForm, gt(requests.createdAt, now - PUBLIC_SUBMISSION_WINDOW_MS)))
          .get()
      )?.count ?? 0
    if (recent + pending.length >= dailyLimit) return { status: 'dailyLimit' }
    // Every address, confirmed before or not, holds one request waiting on its link: each request mails its own.
    const sameAddress = and(eq(requests.workspaceId, workspaceId), eq(requests.contactEmail, email))
    const waiting = await db
      .select({ id: requests.id })
      .from(requests)
      .where(and(sameAddress, eq(requests.intake, 'public_form'), isNotNull(requests.confirmationTokenHash), isNull(requests.archivedAt)))
      .get()
    const waitingInJournal = pending.some(
      ({ request }) => request.contact?.email === email && request.publicIntake.confirmationTokenHash !== undefined,
    )
    if (waiting || waitingInJournal) return { status: 'unconfirmed' }
    return { status: 'admitted' }
  }

  async activeUploadIds(now: number) {
    const workspaceId = await this.workspace()
    return new Set(
      (
        await this.database
          .select({ id: uploadSessions.id })
          .from(uploadSessions)
          .where(
            and(
              eq(uploadSessions.workspaceId, workspaceId),
              isNull(uploadSessions.completedRequestId),
              or(and(gt(uploadSessions.bytes, 0), gt(uploadSessions.expiresAt, now)), gt(uploadSessions.finalizingBytes, 0)),
            ),
          )
          .all()
      ).map(({ id }) => id),
    )
  }

  async hasActiveUploads(now: number) {
    const workspaceId = await this.workspace()
    return (
      (await this.database
        .select({ id: uploadSessions.id })
        .from(uploadSessions)
        .where(
          and(
            eq(uploadSessions.workspaceId, workspaceId),
            isNull(uploadSessions.completedRequestId),
            or(and(gt(uploadSessions.bytes, 0), gt(uploadSessions.expiresAt, now)), gt(uploadSessions.finalizingBytes, 0)),
          ),
        )
        .limit(1)
        .get()) !== undefined
    )
  }

  async incompleteUploadStats(now: number) {
    const workspaceId = await this.workspace()
    return (
      (await this.database
        .select({ count: count(), bytes: sql<number>`coalesce(sum(${uploadSessions.bytes}),0)` })
        .from(uploadSessions)
        .where(
          and(
            eq(uploadSessions.workspaceId, workspaceId),
            isNull(uploadSessions.completedRequestId),
            gt(uploadSessions.bytes, 0),
            gt(uploadSessions.expiresAt, now),
          ),
        )
        .get()) ?? { count: 0, bytes: 0 }
    )
  }

  async reconcileManagedStorageUsage(persistedBytes: number) {
    const workspaceId = await this.workspace()
    await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) throw new Error('managed storage entitlement is missing')
      const previous = (await tx
        .select({ persistedBytes: managedStorageUsage.persistedBytes, assetReservedBytes: managedStorageUsage.assetReservedBytes })
        .from(managedStorageUsage)
        .where(eq(managedStorageUsage.workspaceId, workspaceId))
        .get()) ?? { persistedBytes: 0, assetReservedBytes: 0 }
      const finalizingBytes =
        (
          await tx
            .select({ bytes: sql<number>`coalesce(sum(${uploadSessions.finalizingBytes}),0)` })
            .from(uploadSessions)
            .where(and(eq(uploadSessions.workspaceId, workspaceId), gt(uploadSessions.finalizingBytes, 0)))
            .get()
        )?.bytes ?? 0
      await tx
        .insert(managedStorageUsage)
        .values({ workspaceId, persistedBytes, assetReservedBytes: finalizingBytes })
        .onConflictDoUpdate({ target: managedStorageUsage.workspaceId, set: { persistedBytes, assetReservedBytes: finalizingBytes } })
        .run()
      const persistedDelta = persistedBytes - previous.persistedBytes
      const reservedDelta = finalizingBytes - previous.assetReservedBytes
      await tx
        .update(managedStorageAccounts)
        .set({
          persistedBytes: sql`CASE WHEN ${managedStorageAccounts.persistedBytes} + ${persistedDelta} > 0 THEN ${managedStorageAccounts.persistedBytes} + ${persistedDelta} ELSE 0 END`,
          assetReservedBytes: sql`CASE WHEN ${managedStorageAccounts.assetReservedBytes} + ${reservedDelta} > 0 THEN ${managedStorageAccounts.assetReservedBytes} + ${reservedDelta} ELSE 0 END`,
        })
        .where(eq(managedStorageAccounts.ownerId, ownerId))
        .run()
    })
  }

  async claimManagedStorage(ownerId: string, workspaceLimit: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockManagedStorageAccount(tx, ownerId)
      const existing = await tx
        .select({ ownerId: managedStorageEntitlements.ownerId })
        .from(managedStorageEntitlements)
        .where(eq(managedStorageEntitlements.workspaceId, workspaceId))
        .get()
      if (existing?.ownerId === ownerId) return false
      if (existing) throw new Response('managed storage belongs to another workspace owner', { status: 409 })
      const used =
        (await tx.select({ count: count() }).from(managedStorageEntitlements).where(eq(managedStorageEntitlements.ownerId, ownerId)).get())
          ?.count ?? 0
      if (used >= workspaceLimit) throw new Response(`managed storage is limited to ${workspaceLimit} owned workspaces`, { status: 409 })
      await tx.insert(managedStorageEntitlements).values({ workspaceId, ownerId }).run()
      await tx.insert(managedStorageUsage).values({ workspaceId }).onConflictDoNothing().run()
      await this.moveManagedStorageUsage(tx, workspaceId, { to: ownerId })
      return true
    })
  }

  async workspaceOwnerId() {
    return (
      await this.database
        .select({ userId: member.userId })
        .from(member)
        .where(and(eq(member.organizationId, await this.workspace()), eq(member.role, 'owner')))
        .get()
    )?.userId
  }

  async managedStorageEligible(ownerId: string, workspaceLimit: number) {
    const workspaceId = await this.workspace()
    const entitlement = await this.database
      .select({ ownerId: managedStorageEntitlements.ownerId })
      .from(managedStorageEntitlements)
      .where(eq(managedStorageEntitlements.workspaceId, workspaceId))
      .get()
    if (entitlement) return entitlement.ownerId === ownerId
    const used =
      (
        await this.database
          .select({ count: count() })
          .from(managedStorageEntitlements)
          .where(eq(managedStorageEntitlements.ownerId, ownerId))
          .get()
      )?.count ?? 0
    return used < workspaceLimit
  }

  async releaseManagedStorage() {
    await this.managedStorageTransaction((tx) => this.releaseManagedStorageWith(tx))
  }

  private async releaseManagedStorageWith(database: DatabaseExecutor) {
    const ownerId = await this.lockManagedStorageHolder(database)
    if (!ownerId) return
    const workspaceId = await this.workspace()
    await this.moveManagedStorageUsage(database, workspaceId, { from: ownerId })
    await database.delete(managedStorageEntitlements).where(eq(managedStorageEntitlements.workspaceId, workspaceId)).run()
  }

  /**
   * Takes the workspace's usage off its entitled owner's account ahead of deleting the workspace, whose
   * usage row cascades away. If the deletion then fails, the next reconcile charges the usage again.
   */
  async refundManagedStorageUsage() {
    const workspaceId = await this.workspace()
    await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) return
      await this.moveManagedStorageUsage(tx, workspaceId, { from: ownerId })
      await tx
        .update(managedStorageUsage)
        .set({ persistedBytes: 0, assetReservedBytes: 0 })
        .where(eq(managedStorageUsage.workspaceId, workspaceId))
        .run()
    })
  }

  /** Names of the surviving workspaces whose entitlement {@link handOverManagedStorage} could not move. */
  async managedStorageHandoverBlockers(ownerId: string, deletedWorkspaceIds: string[], workspaceLimit: number) {
    return (await this.managedStorageHandovers(this.database, ownerId, deletedWorkspaceIds, workspaceLimit)).blocked
  }

  /**
   * Moves every entitlement `ownerId` holds on a workspace that outlives the account to another owner
   * of that workspace, carrying its usage across, because the entitlement and its account are deleted
   * with the user.
   */
  async handOverManagedStorage(ownerId: string, deletedWorkspaceIds: string[], workspaceLimit: number) {
    await this.database.transaction(async (tx) => {
      // Claims lock their account before counting, so every candidate is locked before successors are chosen.
      const candidates = await tx
        .selectDistinct({ userId: member.userId })
        .from(member)
        .innerJoin(managedStorageEntitlements, eq(managedStorageEntitlements.workspaceId, member.organizationId))
        .where(and(eq(managedStorageEntitlements.ownerId, ownerId), eq(member.role, 'owner')))
        .all()
      for (const account of [...new Set([ownerId, ...candidates.map(({ userId }) => userId)])].sort())
        await this.lockManagedStorageAccount(tx, account)
      const { handovers, blocked } = await this.managedStorageHandovers(tx, ownerId, deletedWorkspaceIds, workspaceLimit)
      if (blocked.length > 0) throw new Response(`included storage for ${blocked.join(', ')} has no owner to move to`, { status: 409 })
      for (const { workspaceId, successorId } of handovers) {
        await tx
          .update(managedStorageEntitlements)
          .set({ ownerId: successorId })
          .where(eq(managedStorageEntitlements.workspaceId, workspaceId))
          .run()
        await this.moveManagedStorageUsage(tx, workspaceId, { from: ownerId, to: successorId })
      }
    })
  }

  /** Moves a workspace's usage between the accounts whose locks the caller holds; omitting a side adds or removes it. */
  private async moveManagedStorageUsage(database: DatabaseExecutor, workspaceId: string, accounts: { from?: string; to?: string }) {
    const usage = await database
      .select({ persistedBytes: managedStorageUsage.persistedBytes, assetReservedBytes: managedStorageUsage.assetReservedBytes })
      .from(managedStorageUsage)
      .where(eq(managedStorageUsage.workspaceId, workspaceId))
      .get()
    const persistedBytes = usage?.persistedBytes ?? 0
    const assetReservedBytes = usage?.assetReservedBytes ?? 0
    if (accounts.to)
      await database
        .update(managedStorageAccounts)
        .set({
          persistedBytes: sql`${managedStorageAccounts.persistedBytes} + ${persistedBytes}`,
          assetReservedBytes: sql`${managedStorageAccounts.assetReservedBytes} + ${assetReservedBytes}`,
        })
        .where(eq(managedStorageAccounts.ownerId, accounts.to))
        .run()
    if (accounts.from)
      await database
        .update(managedStorageAccounts)
        .set({
          persistedBytes: sql`CASE WHEN ${managedStorageAccounts.persistedBytes} > ${persistedBytes} THEN ${managedStorageAccounts.persistedBytes} - ${persistedBytes} ELSE 0 END`,
          assetReservedBytes: sql`CASE WHEN ${managedStorageAccounts.assetReservedBytes} > ${assetReservedBytes} THEN ${managedStorageAccounts.assetReservedBytes} - ${assetReservedBytes} ELSE 0 END`,
        })
        .where(eq(managedStorageAccounts.ownerId, accounts.from))
        .run()
  }

  // Each entitlement goes to the workspace's longest-standing other owner with room under the limit.
  private async managedStorageHandovers(
    database: DatabaseExecutor,
    ownerId: string,
    deletedWorkspaceIds: string[],
    workspaceLimit: number,
  ) {
    const entitled = (
      await database
        .select({ workspaceId: managedStorageEntitlements.workspaceId, name: organization.name })
        .from(managedStorageEntitlements)
        .innerJoin(organization, eq(organization.id, managedStorageEntitlements.workspaceId))
        .where(eq(managedStorageEntitlements.ownerId, ownerId))
        .orderBy(organization.name, organization.id)
        .all()
    ).filter(({ workspaceId }) => !deletedWorkspaceIds.includes(workspaceId))
    const entitlementCounts = new Map<string, number>()
    const handovers: { workspaceId: string; successorId: string }[] = []
    const blocked: string[] = []
    for (const { workspaceId, name } of entitled) {
      const owners = await database
        .select({ userId: member.userId })
        .from(member)
        .where(and(eq(member.organizationId, workspaceId), eq(member.role, 'owner'), ne(member.userId, ownerId)))
        .orderBy(member.createdAt, member.id)
        .all()
      let successorId: string | undefined
      for (const { userId } of owners) {
        const used = entitlementCounts.get(userId) ?? (await this.countManagedStorageEntitlements(database, userId))
        entitlementCounts.set(userId, used)
        if (used >= workspaceLimit) continue
        successorId = userId
        entitlementCounts.set(userId, used + 1)
        break
      }
      if (successorId) handovers.push({ workspaceId, successorId })
      else blocked.push(name)
    }
    return { handovers, blocked }
  }

  async reserveManagedAssetBytes(bytes: number, quota: number) {
    if (bytes <= 0) return true
    const workspaceId = await this.workspace()
    return await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) throw new Error('managed storage entitlement is missing')
      const uploads = await this.managedUploadBytes(tx, ownerId, Date.now())
      const updated = await tx
        .update(managedStorageAccounts)
        .set({ assetReservedBytes: sql`${managedStorageAccounts.assetReservedBytes} + ${bytes}` })
        .where(
          and(
            eq(managedStorageAccounts.ownerId, ownerId),
            sql`${managedStorageAccounts.persistedBytes} + ${managedStorageAccounts.assetReservedBytes} + ${uploads} + ${bytes} <= ${quota}`,
          ),
        )
        .returning({ ownerId: managedStorageAccounts.ownerId })
        .get()
      if (!updated) return false
      await tx
        .update(managedStorageUsage)
        .set({ assetReservedBytes: sql`${managedStorageUsage.assetReservedBytes} + ${bytes}` })
        .where(eq(managedStorageUsage.workspaceId, workspaceId))
        .run()
      return true
    })
  }

  async finishManagedAssetReservation(reservedBytes: number, persistedDelta: number) {
    const workspaceId = await this.workspace()
    await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) throw new Error('managed storage entitlement is missing')
      await tx
        .update(managedStorageUsage)
        .set({
          assetReservedBytes: sql`CASE WHEN ${managedStorageUsage.assetReservedBytes} > ${reservedBytes} THEN ${managedStorageUsage.assetReservedBytes} - ${reservedBytes} ELSE 0 END`,
          persistedBytes: sql`CASE WHEN ${managedStorageUsage.persistedBytes} + ${persistedDelta} > 0 THEN ${managedStorageUsage.persistedBytes} + ${persistedDelta} ELSE 0 END`,
        })
        .where(eq(managedStorageUsage.workspaceId, workspaceId))
        .run()
      await tx
        .update(managedStorageAccounts)
        .set({
          assetReservedBytes: sql`CASE WHEN ${managedStorageAccounts.assetReservedBytes} > ${reservedBytes} THEN ${managedStorageAccounts.assetReservedBytes} - ${reservedBytes} ELSE 0 END`,
          persistedBytes: sql`CASE WHEN ${managedStorageAccounts.persistedBytes} + ${persistedDelta} > 0 THEN ${managedStorageAccounts.persistedBytes} + ${persistedDelta} ELSE 0 END`,
        })
        .where(eq(managedStorageAccounts.ownerId, ownerId))
        .run()
    })
  }

  async beginManagedUploadFinalize(uploadId: string) {
    const workspaceId = await this.workspace()
    return await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) throw new Error('managed storage entitlement is missing')
      const session = await tx
        .select({ bytes: uploadSessions.bytes, finalizingBytes: uploadSessions.finalizingBytes })
        .from(uploadSessions)
        .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
        .get()
      if (!session) throw new Response('upload session not found', { status: 404 })
      if (session.finalizingBytes > 0) return session.finalizingBytes
      if (session.bytes <= 0) throw new Response('upload reservation is missing', { status: 409 })
      const converted = await tx
        .update(uploadSessions)
        .set({ bytes: 0, finalizingBytes: session.bytes })
        .where(
          and(
            eq(uploadSessions.workspaceId, workspaceId),
            eq(uploadSessions.id, uploadId),
            eq(uploadSessions.bytes, session.bytes),
            gt(uploadSessions.expiresAt, Date.now()),
          ),
        )
        .returning({ id: uploadSessions.id })
        .get()
      if (!converted) throw new Response('upload reservation expired', { status: 409 })
      await tx
        .update(managedStorageUsage)
        .set({ assetReservedBytes: sql`${managedStorageUsage.assetReservedBytes} + ${session.bytes}` })
        .where(eq(managedStorageUsage.workspaceId, workspaceId))
        .run()
      await tx
        .update(managedStorageAccounts)
        .set({ assetReservedBytes: sql`${managedStorageAccounts.assetReservedBytes} + ${session.bytes}` })
        .where(eq(managedStorageAccounts.ownerId, ownerId))
        .run()
      return session.bytes
    })
  }

  async finishManagedUploadFinalize(uploadId: string, persistedDelta: number) {
    const workspaceId = await this.workspace()
    await this.managedStorageTransaction(async (tx) => {
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) throw new Error('managed storage entitlement is missing')
      await this.settleUploadFinalize(tx, workspaceId, ownerId, uploadId, persistedDelta)
    })
  }

  private async settleUploadFinalize(
    database: DatabaseExecutor,
    workspaceId: string,
    ownerId: string,
    uploadId: string,
    persistedDelta: number,
  ) {
    const session = await database
      .select({ finalizingBytes: uploadSessions.finalizingBytes })
      .from(uploadSessions)
      .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
      .get()
    if (!session?.finalizingBytes) return
    await database
      .update(managedStorageUsage)
      .set({
        assetReservedBytes: sql`CASE WHEN ${managedStorageUsage.assetReservedBytes} > ${session.finalizingBytes} THEN ${managedStorageUsage.assetReservedBytes} - ${session.finalizingBytes} ELSE 0 END`,
        persistedBytes: sql`${managedStorageUsage.persistedBytes} + ${persistedDelta}`,
      })
      .where(eq(managedStorageUsage.workspaceId, workspaceId))
      .run()
    await database
      .update(uploadSessions)
      .set({ finalizingBytes: 0 })
      .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId)))
      .run()
    await database
      .update(managedStorageAccounts)
      .set({
        assetReservedBytes: sql`CASE WHEN ${managedStorageAccounts.assetReservedBytes} > ${session.finalizingBytes} THEN ${managedStorageAccounts.assetReservedBytes} - ${session.finalizingBytes} ELSE 0 END`,
        persistedBytes: sql`${managedStorageAccounts.persistedBytes} + ${persistedDelta}`,
      })
      .where(eq(managedStorageAccounts.ownerId, ownerId))
      .run()
  }

  async managedStorageRemaining(quota: number, owner?: string) {
    const ownerId = owner ?? (await this.managedStorageOwner(this.database))
    if (!ownerId) return quota
    const [usage, uploads] = await Promise.all([
      this.database.select().from(managedStorageAccounts).where(eq(managedStorageAccounts.ownerId, ownerId)).get(),
      this.managedUploadBytes(this.database, ownerId, Date.now()),
    ])
    return Math.max(0, quota - (usage?.persistedBytes ?? 0) - (usage?.assetReservedBytes ?? 0) - uploads)
  }

  async managedStoragePlan(ownerId?: string): Promise<StoragePlan> {
    const referenceId = ownerId ?? (await this.managedStorageOwner(this.database))
    if (!referenceId) return 'free'
    const subscriptions = await this.database
      .select({ plan: subscription.plan })
      .from(subscription)
      .where(and(eq(subscription.referenceId, referenceId), inArray(subscription.status, ACTIVE_SUBSCRIPTION_STATUSES)))
      .all()
    return highestStoragePlan(subscriptions.map(({ plan }) => plan))
  }

  // The account whose plan governs this workspace's allowance, which is not always its owner.
  async managedStorageOwnerId() {
    return await this.managedStorageOwner(this.database)
  }

  // Whether the account has any workspace on included storage, which is what decides if an
  // allowance is worth reporting at all.
  async managedStorageEntitlementCount(ownerId: string) {
    return await this.countManagedStorageEntitlements(this.database, ownerId)
  }

  private async countManagedStorageEntitlements(database: DatabaseExecutor, ownerId: string) {
    return (
      (
        await database
          .select({ total: count() })
          .from(managedStorageEntitlements)
          .where(eq(managedStorageEntitlements.ownerId, ownerId))
          .get()
      )?.total ?? 0
    )
  }

  // Stripe syncs these through Better Auth, so the renewal and cancellation state needs no API call.
  async managedStorageSubscription(ownerId: string) {
    return await this.database
      .select({
        plan: subscription.plan,
        status: subscription.status,
        periodEnd: subscription.periodEnd,
        trialEnd: subscription.trialEnd,
        cancelAt: subscription.cancelAt,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        billingInterval: subscription.billingInterval,
      })
      .from(subscription)
      .where(and(eq(subscription.referenceId, ownerId), inArray(subscription.status, ACTIVE_SUBSCRIPTION_STATUSES)))
      .get()
  }

  /**
   * One allowance is shared by every workspace entitled to an account, so the plan page has to show
   * where it went rather than only the workspace being viewed.
   */
  async managedStorageWorkspaceUsage(ownerId: string) {
    return await this.database
      .select({
        workspaceId: managedStorageEntitlements.workspaceId,
        name: organization.name,
        slug: organization.slug,
        usedBytes: sql<number>`COALESCE(${managedStorageUsage.persistedBytes}, 0) + COALESCE(${managedStorageUsage.assetReservedBytes}, 0)`,
      })
      .from(managedStorageEntitlements)
      .innerJoin(organization, eq(organization.id, managedStorageEntitlements.workspaceId))
      .leftJoin(managedStorageUsage, eq(managedStorageUsage.workspaceId, managedStorageEntitlements.workspaceId))
      .where(eq(managedStorageEntitlements.ownerId, ownerId))
      .all()
  }

  private async managedStorageOwner(database: DatabaseExecutor) {
    return (
      await database
        .select({ ownerId: managedStorageEntitlements.ownerId })
        .from(managedStorageEntitlements)
        .where(eq(managedStorageEntitlements.workspaceId, await this.workspace()))
        .get()
    )?.ownerId
  }

  /**
   * Runs `operation` in a transaction, restarting it when {@link lockManagedStorageHolder} finds the
   * entitlement moved; restarting releases the stale account lock, so no transaction waits for a
   * second account while holding one.
   */
  private async managedStorageTransaction<T>(operation: (tx: DatabaseExecutor) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.database.transaction(operation)
      } catch (error) {
        if (!(error instanceof ManagedStorageHolderMoved) || attempt >= MANAGED_STORAGE_HOLDER_ATTEMPTS) throw error
      }
    }
  }

  /**
   * Locks the account holding this workspace's entitlement. Every entitlement change holds the
   * previous holder's lock, so the holder read again under that lock stays put until commit.
   */
  private async lockManagedStorageHolder(database: DatabaseExecutor) {
    const ownerId = await this.managedStorageOwner(database)
    if (!ownerId) return undefined
    await this.lockManagedStorageAccount(database, ownerId)
    if ((await this.managedStorageOwner(database)) !== ownerId) throw new ManagedStorageHolderMoved()
    return ownerId
  }

  private async lockManagedStorageAccount(database: DatabaseExecutor, ownerId: string) {
    await database.insert(managedStorageAccounts).values({ ownerId }).onConflictDoNothing().run()
    await database
      .update(managedStorageAccounts)
      .set({ persistedBytes: sql`${managedStorageAccounts.persistedBytes}` })
      .where(eq(managedStorageAccounts.ownerId, ownerId))
      .run()
  }

  private async managedUploadBytes(database: DatabaseExecutor, ownerId: string, now: number) {
    return (
      (
        await database
          .select({ bytes: sql<number>`coalesce(sum(${uploadSessions.bytes}),0)` })
          .from(uploadSessions)
          .innerJoin(managedStorageEntitlements, eq(managedStorageEntitlements.workspaceId, uploadSessions.workspaceId))
          .where(
            and(
              eq(managedStorageEntitlements.ownerId, ownerId),
              isNull(uploadSessions.completedRequestId),
              gt(uploadSessions.bytes, 0),
              gt(uploadSessions.expiresAt, now),
            ),
          )
          .get()
      )?.bytes ?? 0
    )
  }

  async uploadIdsOwnedBy(ownerId: string) {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select({ id: uploadSessions.id })
        .from(uploadSessions)
        .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.ownerId, ownerId)))
        .all()
    ).map(({ id }) => id)
  }

  async refreshUploadSession(uploadId: string, ownerId: string, expiresAt: number, size: number) {
    const workspaceId = await this.workspace()
    const session = await this.database
      .update(uploadSessions)
      .set({ expiresAt })
      .where(
        and(
          eq(uploadSessions.workspaceId, workspaceId),
          eq(uploadSessions.id, uploadId),
          eq(uploadSessions.ownerId, ownerId),
          or(
            isNotNull(uploadSessions.completedRequestId),
            eq(uploadSessions.finalizingBytes, size),
            and(gt(uploadSessions.expiresAt, Date.now()), eq(uploadSessions.bytes, size)),
          ),
        ),
      )
      .returning({ id: uploadSessions.id })
      .get()
    return Boolean(session)
  }

  private async cancellableUpload(uploadId: string, ownerId: string) {
    return and(
      eq(uploadSessions.workspaceId, await this.workspace()),
      eq(uploadSessions.id, uploadId),
      eq(uploadSessions.ownerId, ownerId),
      isNull(uploadSessions.completedRequestId),
      eq(uploadSessions.finalizingBytes, 0),
      notExists(
        this.database
          .select({ id: operations.id })
          .from(operations)
          .where(and(eq(operations.workspaceId, uploadSessions.workspaceId), eq(operations.uploadId, uploadSessions.id))),
      ),
    )
  }

  async canCancelUpload(uploadId: string, ownerId: string) {
    return Boolean(
      await this.database
        .select({ id: uploadSessions.id })
        .from(uploadSessions)
        .where(await this.cancellableUpload(uploadId, ownerId))
        .get(),
    )
  }

  async releaseUploadSession(uploadId: string, ownerId: string) {
    await this.database
      .delete(uploadSessions)
      .where(await this.cancellableUpload(uploadId, ownerId))
      .run()
  }

  async deleteUploadSessions(ownerId: string) {
    const workspaceId = await this.workspace()
    await this.database
      .delete(uploadSessions)
      .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.ownerId, ownerId)))
      .run()
  }

  async getCompletedUpload(uploadId: string, ownerId: string) {
    const workspaceId = await this.workspace()
    return (
      (
        await this.database
          .select({ id: uploadSessions.completedRequestId })
          .from(uploadSessions)
          .where(and(eq(uploadSessions.workspaceId, workspaceId), eq(uploadSessions.id, uploadId), eq(uploadSessions.ownerId, ownerId)))
          .get()
      )?.id ?? undefined
    )
  }

  async updateRequestFilePath(id: string, previousPath: string, nextPath: string) {
    return (
      (
        await this.database
          .update(requests)
          .set({ filePath: nextPath })
          .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id), eq(requests.filePath, previousPath)))
          .run()
      ).changes === 1
    )
  }

  async moveCopies(input: CopyMove, database?: DatabaseExecutor) {
    if (database) return await this.moveCards(database, [input], 'invalid move')
    await this.database.transaction(async (tx) => await this.moveCards(tx, [input], 'invalid move'))
  }

  async moveCopiesBatch(inputs: CopyMove[]) {
    await this.database.transaction(async (tx) => {
      await this.assertNoActiveOperation(tx, inputs)
      await this.moveCards(tx, inputs, 'invalid move')
    })
  }

  private async assertNoActiveOperation(database: DatabaseExecutor, inputs: CopyMove[]) {
    if (inputs.length === 0) return
    const active = await database
      .select({ requestId: operations.requestId })
      .from(operations)
      .where(
        and(
          eq(operations.workspaceId, await this.workspace()),
          inArray(
            operations.requestId,
            inputs.map(({ id }) => id),
          ),
          ne(operations.state, 'committed'),
        ),
      )
      .limit(1)
      .get()
    if (active) throw new Response('another operation is already running for this request', { status: 409 })
  }

  /** Checks each print and stage still holds the cards the moves take copies of, then moves the copies and the tags they carry. */
  private async moveCards(database: DatabaseExecutor, moves: CopyMove[], message: string) {
    for (const { id, from } of uniqueBy(moves, (move) => `${move.id}:${move.from}`)) {
      const stageMoves = moves.filter((move) => move.id === id && move.from === from)
      const { quantity, tags, removed } = await this.takeCohortCopies(database, id, from, stageMoves, message)
      await this.removeTagCopies(database, id, from, tags, removed, message)
      let remaining = quantity
      for (const [index, move] of stageMoves.entries()) {
        await this.moveCopiesWith(database, move, remaining)
        remaining -= move.count
        for (const [tagId, copies] of removed[index]) {
          await this.addTagCopies(database, tagId, id, move.to, copies, tags.find((tag) => tag.id === tagId)!.sortOrder)
        }
      }
    }
  }

  async reorderRequest(id: string, order: number) {
    const workspaceId = await this.workspace()
    await this.database
      .update(requestStatuses)
      .set({ sortOrder: order })
      .where(and(eq(requestStatuses.workspaceId, workspaceId), eq(requestStatuses.requestId, id)))
      .run()
  }

  async updateRequest(
    id: string,
    fields: {
      name?: string
      quantity?: number
      notes?: string
      sourceUrl?: string
      sourceImageUrl?: string | null
      sourceImagePath?: string | null
      requestedPrintType?: PrintType | null
      printerId?: string | null
      automaticPrinterAssignment?: boolean
      materialId?: string | null
      estimatedMaterialOverride?: number | null
      estimatedPrintMinutesOverride?: number | null
      contact?: RequestContact
    },
  ) {
    await this.database.transaction(async (tx) => {
      const active = await tx
        .select({ id: operations.id })
        .from(operations)
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.requestId, id), ne(operations.state, 'committed')))
        .limit(1)
        .get()
      if (active) throw new Response('another operation is already running for this request', { status: 409 })
      const request = await this.getRequestFrom(tx, id)
      if (!request) throw new Error('not found')
      if (fields.quantity !== undefined) {
        const started = workflow.statuses.slice(1).reduce((sum, status) => sum + (request.counts[status.id] ?? 0), 0)
        if (fields.quantity < Math.max(started, 1)) throw new QuantityEditRefused('quantityBelowStarted')
        const initialQuantity = fields.quantity - started
        const cut = (request.counts[initialStatus().id] ?? 0) - initialQuantity
        if (cut > 0) await this.logCopyStageChange(tx, { requestId: id, from: initialStatus().id, copies: cut, at: Date.now() })
        if (cut < 0) await this.logCopyStageChange(tx, { requestId: id, to: initialStatus().id, copies: -cut, at: Date.now() })
        const assignments = and(
          eq(printGroupItems.workspaceId, await this.workspace()),
          eq(printGroupItems.requestId, id),
          eq(printGroupItems.statusId, initialStatus().id),
        )
        if (initialQuantity === 0) await tx.delete(printGroupItems).where(assignments).run()
        else {
          await tx
            .update(printGroupItems)
            .set({
              quantity: sql`CASE WHEN ${printGroupItems.quantity} > ${initialQuantity} THEN ${initialQuantity} ELSE ${printGroupItems.quantity} END`,
            })
            .where(assignments)
            .run()
        }
        // Only while the first stage still holds what was read, so a move committed since can't leave the counts and log wrong.
        const waiting = await tx
          .update(requestStatuses)
          .set({ quantity: fields.quantity - started })
          .where(
            and(
              eq(requestStatuses.workspaceId, await this.workspace()),
              eq(requestStatuses.requestId, id),
              eq(requestStatuses.statusId, initialStatus().id),
              eq(requestStatuses.quantity, request.counts[initialStatus().id] ?? 0),
            ),
          )
          .run()
        if (waiting.changes !== 1) throw new QuantityEditRefused('copiesMovedDuringQuantityChange')
      }
      await tx
        .update(requests)
        .set({
          name: fields.name ?? request.name,
          quantity: fields.quantity ?? request.quantity,
          notes: fields.notes ?? request.notes ?? null,
          sourceUrl: fields.sourceUrl ?? request.sourceUrl ?? null,
          sourceImageUrl: fields.sourceImageUrl === undefined ? (request.sourceImageUrl ?? null) : fields.sourceImageUrl,
          ...(fields.sourceImagePath === undefined ? {} : { sourceImagePath: fields.sourceImagePath }),
          printType: fields.requestedPrintType === undefined ? (request.requestedPrintType ?? null) : fields.requestedPrintType,
          printerId: fields.printerId === undefined ? (request.printerId ?? null) : fields.printerId,
          automaticPrinterAssignment: fields.automaticPrinterAssignment ?? request.automaticPrinterAssignment ?? false,
          materialId: fields.materialId === undefined ? (request.materialId ?? null) : fields.materialId,
          estimatedMaterialOverride:
            fields.estimatedMaterialOverride === undefined ? (request.estimatedMaterialOverride ?? null) : fields.estimatedMaterialOverride,
          estimatedPrintMinutesOverride:
            fields.estimatedPrintMinutesOverride === undefined
              ? (request.estimatedPrintMinutesOverride ?? null)
              : fields.estimatedPrintMinutesOverride,
          ...(fields.contact && {
            contactName: fields.contact.name,
            contactEmail: fields.contact.email,
            ...(fields.contact.email !== request.contact?.email && {
              contactUnsubscribedAt: null,
              // An admin who sets a public request's address vouches for it, as for any contact they enter, so its stage
              // emails start; the confirmation link sent to the old address stops working.
              ...(request.intake === 'public_form' && { contactConfirmedAt: Date.now(), confirmationTokenHash: null }),
            }),
          }),
          updatedAt: Date.now(),
        })
        .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
        .run()
      await this.recordRequestEvent(tx, 'request.updated', id)
    })
  }

  async deleteRequest(id: string, database?: DatabaseExecutor): Promise<void> {
    // The log rows, the webhook event, and the delete land together or not at all.
    if (!database) return await this.database.transaction(async (tx) => await this.deleteRequest(id, tx))
    const workspaceId = await this.workspace()
    await this.recordWebhookEvents(database, ['request.deleted'], async () => {
      const request = await this.getRequestFrom(database, id)
      return request ? [requestDeletedEvent(request)] : []
    })
    // A store order line outlives the request it became, so a replayed delivery still makes nothing; products printing its model lose it.
    await database
      .update(storeOrderLines)
      .set({ requestId: null })
      .where(and(eq(storeOrderLines.workspaceId, workspaceId), eq(storeOrderLines.requestId, id)))
      .run()
    await database
      .update(storeProductLinks)
      .set({ modelRequestId: null })
      .where(and(eq(storeProductLinks.workspaceId, workspaceId), eq(storeProductLinks.modelRequestId, id)))
      .run()
    // The stage log outlives the print, so the copies it finished stay in the report's past periods.
    const stages = await database
      .select({ status: requestStatuses.statusId, quantity: requestStatuses.quantity })
      .from(requestStatuses)
      .where(and(eq(requestStatuses.workspaceId, workspaceId), eq(requestStatuses.requestId, id), gt(requestStatuses.quantity, 0)))
      .all()
    const deletedAt = Date.now()
    for (const { status, quantity } of stages)
      await this.logCopyStageChange(database, { requestId: id, from: status, copies: quantity, at: deletedAt })
    await database
      .delete(requests)
      .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id)))
      .run()
    // Deleting a request drops its plate items, and a running plate left with none would claim the printer's next print.
    await database
      .update(plates)
      .set({ statusId: null, updatedAt: Date.now() })
      .where(
        and(
          eq(plates.workspaceId, workspaceId),
          isNotNull(plates.statusId),
          notExists(
            database
              .select({ id: plateItems.plateId })
              .from(plateItems)
              .where(and(eq(plateItems.workspaceId, workspaceId), eq(plateItems.plateId, plates.id))),
          ),
        ),
      )
      .run()
  }

  async setRequestsArchived(ids: string[], archivedAt: number | null) {
    if (ids.length === 0) return
    await this.database.transaction(async (tx) => {
      await tx
        .update(requests)
        .set(archivedAt === null ? { archivedAt, unarchivedAt: Date.now() } : { archivedAt })
        .where(and(eq(requests.workspaceId, await this.workspace()), inArray(requests.id, ids)))
        .run()
      for (const id of ids) await this.recordRequestEvent(tx, archivedAt === null ? 'request.updated' : 'request.archived', id)
    })
  }

  async archiveRequestsStillDue(
    ids: string[],
    archivedAt: number,
    due: (requests: Pick<PrintRequest, 'id' | 'counts' | 'completedAt' | 'archivedAt' | 'unarchivedAt'>[]) => string[],
  ) {
    if (ids.length === 0) return []
    return await this.database.transaction(async (tx) => {
      const workspaceId = await this.workspace()
      const scope = and(eq(requests.workspaceId, workspaceId), inArray(requests.id, ids))
      const stages = and(eq(requestStatuses.workspaceId, workspaceId), inArray(requestStatuses.requestId, ids))
      // Copy moves and quantity edits write stage rows before the request row, so lock both in that order: these no-op
      // writes wait for an in-flight change to commit, and the reads below then see it.
      await tx
        .update(requestStatuses)
        .set({ quantity: sql`${requestStatuses.quantity}` })
        .where(stages)
        .run()
      await tx
        .update(requests)
        .set({ updatedAt: sql`${requests.updatedAt}` })
        .where(scope)
        .run()
      const rows = await tx
        .select({ id: requests.id, archivedAt: requests.archivedAt, unarchivedAt: requests.unarchivedAt })
        .from(requests)
        .where(scope)
        .all()
      const states = await tx
        .select({
          requestId: requestStatuses.requestId,
          statusId: requestStatuses.statusId,
          quantity: requestStatuses.quantity,
          completedAt: requestStatuses.completedAt,
        })
        .from(requestStatuses)
        .where(stages)
        .all()
      const candidates = rows.map((row) => {
        const own = states.filter((state) => state.requestId === row.id)
        return {
          id: row.id,
          archivedAt: row.archivedAt ?? undefined,
          unarchivedAt: row.unarchivedAt ?? undefined,
          counts: Object.fromEntries(own.map((state) => [state.statusId, state.quantity])),
          completedAt: own.find((state) => state.statusId === 'done')?.completedAt ?? undefined,
        }
      })
      const archived = due(candidates)
      if (archived.length > 0)
        await tx
          .update(requests)
          .set({ archivedAt })
          .where(and(eq(requests.workspaceId, workspaceId), inArray(requests.id, archived)))
          .run()
      for (const id of archived) await this.recordRequestEvent(tx, 'request.archived', id)
      return archived
    })
  }

  async deleteCopiesBatch(inputs: { id: string; status: string; count: number; tagIds?: string[]; deleteRequest: boolean }[]) {
    await this.database.transaction(async (tx) => {
      const workspaceId = await this.workspace()
      const ids = [...new Set(inputs.map(({ id }) => id))]
      const active = await tx
        .select({ requestId: operations.requestId })
        .from(operations)
        .where(and(eq(operations.workspaceId, workspaceId), inArray(operations.requestId, ids), ne(operations.state, 'committed')))
        .limit(1)
        .get()
      if (active) throw new Response('another operation is already running for this request', { status: 409 })
      for (const id of ids) {
        const requestInputs = inputs.filter((input) => input.id === id)
        const deleteRequest = requestInputs.some((input) => input.deleteRequest)
        for (const status of new Set(requestInputs.map((input) => input.status))) {
          const stageInputs = requestInputs.filter((input) => input.status === status)
          const { quantity, tags, removed } = await this.takeCohortCopies(
            tx,
            id,
            status,
            stageInputs.map((input) => ({ count: input.count, tagIds: input.tagIds ?? [] })),
            'invalid group delete',
          )
          if (deleteRequest) continue
          await this.removeTagCopies(tx, id, status, tags, removed, 'invalid group delete')
          const statusUpdate = await tx
            .update(requestStatuses)
            .set({ quantity: sql`${requestStatuses.quantity} - ${copyCount(stageInputs)}` })
            .where(
              and(
                eq(requestStatuses.workspaceId, workspaceId),
                eq(requestStatuses.requestId, id),
                eq(requestStatuses.statusId, status),
                eq(requestStatuses.quantity, quantity),
              ),
            )
            .run()
          if (statusUpdate.changes !== 1) throw new Response('invalid group delete', { status: 409 })
          await this.logCopyStageChange(tx, { requestId: id, from: status, copies: copyCount(stageInputs), at: Date.now() })
        }
        const total = copyCount(requestInputs)
        if (deleteRequest) {
          const request = await tx
            .select({ quantity: requests.quantity })
            .from(requests)
            .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id)))
            .get()
          if (request?.quantity !== total) throw new Response('invalid group delete', { status: 409 })
          await this.deleteRequest(id, tx)
          continue
        }
        const requestUpdate = await tx
          .update(requests)
          .set({ quantity: sql`${requests.quantity} - ${total}`, updatedAt: Date.now() })
          .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id), gt(requests.quantity, total)))
          .run()
        if (requestUpdate.changes !== 1) throw new Response('invalid group delete', { status: 409 })
        await this.recordRequestEvent(tx, 'request.updated', id)
      }
    })
  }

  /** A print's copy count in one stage and its tag counts there, in the order `printGroupCohorts` assigns them. */
  private async stageTags(database: DatabaseExecutor, requestId: string, status: string) {
    const workspaceId = await this.workspace()
    const stage = await database
      .select({ quantity: requestStatuses.quantity })
      .from(requestStatuses)
      .where(
        and(eq(requestStatuses.workspaceId, workspaceId), eq(requestStatuses.requestId, requestId), eq(requestStatuses.statusId, status)),
      )
      .get()
    const tags = await database
      .select({ id: printGroupItems.groupId, count: printGroupItems.quantity, sortOrder: printGroupItems.sortOrder })
      .from(printGroupItems)
      .innerJoin(printGroups, and(eq(printGroups.workspaceId, printGroupItems.workspaceId), eq(printGroups.id, printGroupItems.groupId)))
      .where(
        and(eq(printGroupItems.workspaceId, workspaceId), eq(printGroupItems.requestId, requestId), eq(printGroupItems.statusId, status)),
      )
      .orderBy(printGroups.createdAt, printGroups.id)
      .all()
    return { quantity: stage?.quantity ?? 0, tags }
  }

  /**
   * Checks that the stage still holds the cards, as `printGroupCohorts` draws them, that the takes name, and returns
   * the stage's copy count and tags with the copies each take removes from each tag. Writers condition on the counts
   * read here, so a concurrent change to the same copies fails with 409 instead of being applied twice.
   */
  private async takeCohortCopies(
    database: DatabaseExecutor,
    requestId: string,
    status: string,
    takes: { count: number; tagIds?: string[] }[],
    message: string,
  ) {
    const { quantity, tags } = await this.stageTags(database, requestId, status)
    const removed = printGroupCohortTakes(quantity, tags, takes)
    if (!removed) throw new Response(message, { status: 409 })
    return { quantity, tags, removed }
  }

  /** Takes copies off the stage's tags, failing when a tag count changed since `tags` was read. */
  private async removeTagCopies(
    database: DatabaseExecutor,
    requestId: string,
    status: string,
    tags: { id: string; count: number }[],
    removed: Map<string, number>[],
    message: string,
  ) {
    const workspaceId = await this.workspace()
    for (const tag of tags) {
      const copies = removed.reduce((sum, take) => sum + (take.get(tag.id) ?? 0), 0)
      if (copies === 0) continue
      const item = and(
        eq(printGroupItems.workspaceId, workspaceId),
        eq(printGroupItems.groupId, tag.id),
        eq(printGroupItems.requestId, requestId),
        eq(printGroupItems.statusId, status),
        eq(printGroupItems.quantity, tag.count),
      )
      const update =
        copies === tag.count
          ? await database.delete(printGroupItems).where(item).run()
          : await database
              .update(printGroupItems)
              .set({ quantity: tag.count - copies })
              .where(item)
              .run()
      if (update.changes !== 1) throw new Response(message, { status: 409 })
    }
  }

  private async addTagCopies(
    database: DatabaseExecutor,
    tagId: string,
    requestId: string,
    status: string,
    copies: number,
    sortOrder: number,
  ) {
    const workspaceId = await this.workspace()
    const item = and(
      eq(printGroupItems.workspaceId, workspaceId),
      eq(printGroupItems.groupId, tagId),
      eq(printGroupItems.requestId, requestId),
      eq(printGroupItems.statusId, status),
    )
    const updated = await database
      .update(printGroupItems)
      .set({ quantity: sql`${printGroupItems.quantity} + ${copies}` })
      .where(item)
      .run()
    if (updated.changes === 0) {
      await database
        .insert(printGroupItems)
        .values({ workspaceId, groupId: tagId, requestId, statusId: status, quantity: copies, sortOrder })
        .run()
    }
  }

  async requestsNeedingAssets() {
    return (
      await this.database
        .selectDistinct({ id: requests.id, createdAt: requests.createdAt })
        .from(requests)
        .innerJoin(
          assetGenerationJobs,
          and(eq(assetGenerationJobs.workspaceId, requests.workspaceId), eq(assetGenerationJobs.requestId, requests.id)),
        )
        .where(and(eq(requests.workspaceId, await this.workspace()), inArray(assetGenerationJobs.status, ['pending', 'running'])))
        .orderBy(requests.createdAt)
        .all()
    ).map(({ id }) => id)
  }

  async assetGenerationCandidates(afterId: string | undefined, limit: number) {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .selectDistinct({ id: requests.id })
        .from(requests)
        .leftJoin(
          assetGenerationJobs,
          and(eq(assetGenerationJobs.workspaceId, requests.workspaceId), eq(assetGenerationJobs.requestId, requests.id)),
        )
        .where(
          and(
            eq(requests.workspaceId, workspaceId),
            afterId ? gt(requests.id, afterId) : undefined,
            inArray(assetGenerationJobs.status, ['pending', 'running']),
          ),
        )
        .orderBy(requests.id)
        .limit(limit)
        .all()
    ).map(({ id }) => id)
  }

  async queueAssetGeneration(id: string) {
    const request = await this.getRequest(id)
    if (!request?.filePath) return
    const workspaceId = await this.workspace()
    const now = Date.now()
    await this.database.transaction(async (tx) => {
      const jobs: (typeof assetGenerationJobs.$inferInsert)[] = [
        ...(!request.modelDimensions || request.modelVolumeMm3 === undefined || request.modelSurfaceAreaMm2 === undefined
          ? ([{ workspaceId, requestId: id, stage: 'geometry', status: 'pending', queuedAt: now }] as const)
          : []),
        ...(!request.thumbnailPath
          ? ([{ workspaceId, requestId: id, stage: 'thumbnail', status: 'pending', queuedAt: now }] as const)
          : []),
        ...(!request.previewPath ? ([{ workspaceId, requestId: id, stage: 'preview', status: 'pending', queuedAt: now }] as const) : []),
      ]
      if (jobs.length) {
        await tx.insert(assetGenerationJobs).values(jobs).onConflictDoNothing().run()
        await tx
          .update(requests)
          .set({ assetsGeneratedAt: null })
          .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
          .run()
      }
    })
  }

  async requeueAssetGeneration(id: string, stages: AssetGenerationStage[]) {
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      const now = Date.now()
      // The request before its stages, as `completeAttachOperation` says.
      await tx
        .update(requests)
        .set({ assetsGeneratedAt: null })
        .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id)))
        .run()
      await tx
        .update(assetGenerationJobs)
        .set({ ...requeuedAssetJob, queuedAt: now })
        .where(
          and(
            eq(assetGenerationJobs.workspaceId, workspaceId),
            eq(assetGenerationJobs.requestId, id),
            inArray(assetGenerationJobs.stage, stages),
          ),
        )
        .run()
    })
  }

  async startAssetGeneration(id: string, stages: AssetGenerationStage[]) {
    const workspaceId = await this.workspace()
    await this.database
      .update(assetGenerationJobs)
      .set({ status: 'running', startedAt: Date.now(), finishedAt: null, error: null, failureKind: null })
      .where(
        and(
          eq(assetGenerationJobs.workspaceId, workspaceId),
          eq(assetGenerationJobs.requestId, id),
          inArray(assetGenerationJobs.stage, stages),
          eq(assetGenerationJobs.status, 'pending'),
        ),
      )
      .run()
  }

  /**
   * Records a running stage's outcome. A stage that is no longer running, such as one a model replaced mid-pass sent back
   * to pending, keeps its state, so a pass over the old model cannot record its assets for the new one. Given the model
   * file the pass read, it records nothing once the request holds another, and leaves the stage to the pass that claimed
   * it for that file.
   */
  async finishAssetGeneration(id: string, stage: AssetGenerationStage, outcome: AssetGenerationOutcome, sourcePath?: string) {
    const workspaceId = await this.workspace()
    let recorded = false
    await this.database.transaction(async (tx) => {
      const now = Date.now()
      // The request before its stages, as `completeAttachOperation` says. The no-op write leaves `file_name`, and so the
      // model revision, alone. It re-checks the file once an attach it waited for commits, and a stage still running over
      // another file belongs to a pass that claimed it for that file.
      const held = await tx
        .update(requests)
        .set({ updatedAt: sql`${requests.updatedAt}` })
        .where(
          and(
            eq(requests.workspaceId, workspaceId),
            eq(requests.id, id),
            sourcePath === undefined ? undefined : eq(requests.filePath, sourcePath),
          ),
        )
        .run()
      if (held.changes !== 1) return
      const finished = await tx
        .update(assetGenerationJobs)
        .set({
          status: outcome.status,
          error: outcome.error?.slice(0, 1_000) ?? null,
          failureKind: outcome.status === 'failed' ? outcome.failureKind : null,
          requiredBytes: outcome.status === 'failed' ? (outcome.requiredBytes ?? null) : null,
          finishedAt: now,
        })
        .where(
          and(
            eq(assetGenerationJobs.workspaceId, workspaceId),
            eq(assetGenerationJobs.requestId, id),
            eq(assetGenerationJobs.stage, stage),
            eq(assetGenerationJobs.status, 'running'),
          ),
        )
        .run()
      if (finished.changes !== 1) return
      recorded = true
      if (outcome.status !== 'failed' && outcome.path) {
        await tx
          .update(requests)
          .set({ [assetPathColumn[stage]]: outcome.path, updatedAt: now })
          .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
          .run()
      }
      const unfinished = await tx
        .select({ requestId: assetGenerationJobs.requestId })
        .from(assetGenerationJobs)
        .where(
          and(
            eq(assetGenerationJobs.workspaceId, workspaceId),
            eq(assetGenerationJobs.requestId, id),
            inArray(assetGenerationJobs.status, ['pending', 'running']),
          ),
        )
        .limit(1)
        .get()
      if (!unfinished)
        await tx
          .update(requests)
          .set({ assetsGeneratedAt: now, updatedAt: now })
          .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
          .run()
    })
    return recorded
  }

  async listAssetGenerationJobs(stage?: AssetGenerationStage) {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select({ job: assetGenerationJobs })
        .from(assetGenerationJobs)
        .innerJoin(requests, and(eq(requests.workspaceId, assetGenerationJobs.workspaceId), eq(requests.id, assetGenerationJobs.requestId)))
        .where(and(eq(assetGenerationJobs.workspaceId, workspaceId), stage ? eq(assetGenerationJobs.stage, stage) : undefined))
        .orderBy(assetGenerationJobs.queuedAt, assetGenerationJobs.stage)
        .all()
    ).map(({ job }) => mapAssetGenerationJob(job))
  }

  async assetGenerationJobs(id: string) {
    if (!(await this.getRequest(id))) return []
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select()
        .from(assetGenerationJobs)
        .where(and(eq(assetGenerationJobs.workspaceId, workspaceId), eq(assetGenerationJobs.requestId, id)))
        .orderBy(assetGenerationJobs.stage)
        .all()
    ).map(mapAssetGenerationJob)
  }

  async storageFailedAssetGeneration(limit: number, room = Number.MAX_SAFE_INTEGER) {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        requestId: assetGenerationJobs.requestId,
        stage: assetGenerationJobs.stage,
        needed: assetGenerationJobs.requiredBytes,
        filePath: requests.filePath,
      })
      .from(assetGenerationJobs)
      .innerJoin(requests, and(eq(requests.workspaceId, assetGenerationJobs.workspaceId), eq(requests.id, assetGenerationJobs.requestId)))
      .where(
        and(
          eq(assetGenerationJobs.workspaceId, workspaceId),
          eq(assetGenerationJobs.status, 'failed'),
          eq(assetGenerationJobs.failureKind, 'storage'),
        ),
      )
      .orderBy(assetGenerationJobs.finishedAt, assetGenerationJobs.requestId)
      .all()
    // Setting a print again moves it behind the ones before it, so the prints end up ordered by their latest failure.
    const prints = new Map<string, typeof rows>()
    for (const row of rows) {
      const stages = prints.get(row.requestId) ?? []
      prints.delete(row.requestId)
      prints.set(row.requestId, [...stages, row])
    }
    const fitting: StorageFailedStages[] = []
    let left = room
    for (const [requestId, stages] of prints) {
      if (fitting.length === limit) break
      const { taken, bytes } = stagesThatFit(stages, left)
      if (!taken.length) continue
      left -= bytes
      fitting.push({ requestId, stages: taken })
    }
    return fitting
  }

  async requeueStorageFailedAssetGeneration(prints?: StorageFailedStages[]) {
    if (prints && !prints.length) return
    const workspaceId = await this.workspace()
    await this.database
      .update(assetGenerationJobs)
      .set({ ...requeuedAssetJob, queuedAt: Date.now() })
      .where(
        and(
          eq(assetGenerationJobs.workspaceId, workspaceId),
          eq(assetGenerationJobs.status, 'failed'),
          eq(assetGenerationJobs.failureKind, 'storage'),
          prints
            ? or(
                ...prints.map(({ requestId, stages }) =>
                  and(eq(assetGenerationJobs.requestId, requestId), inArray(assetGenerationJobs.stage, stages)),
                ),
              )
            : isNull(assetGenerationJobs.requiredBytes),
        ),
      )
      .run()
  }

  async requeueInterruptedAssetGeneration() {
    const workspaceId = await this.workspace()
    await this.database
      .update(assetGenerationJobs)
      .set({ ...requeuedAssetJob, queuedAt: Date.now() })
      .where(and(eq(assetGenerationJobs.workspaceId, workspaceId), eq(assetGenerationJobs.status, 'running')))
      .run()
  }

  async setModelDimensions(
    id: string,
    dimensions: ModelDimensions,
    volumeMm3?: number,
    surfaceAreaMm2?: number,
    pass?: AssetGenerationStage[],
    sourcePath?: string,
  ) {
    const workspaceId = await this.workspace()
    const written = await this.database.transaction(async (tx) => {
      const request = and(eq(requests.workspaceId, workspaceId), eq(requests.id, id))
      // The jobs check runs as its own statement once this holds the request row, so it reads a replacement that committed
      // while this waited; Postgres re-checks only the locked row itself, not a subquery, when a waiting update resumes.
      // It writes `updated_at` to itself, never `file_name`, whose write while an attach is under way starts a new model
      // revision (the `requests_model_revision` trigger).
      if (pass)
        await tx
          .update(requests)
          .set({ updatedAt: sql`${requests.updatedAt}` })
          .where(request)
          .run()
      return await tx
        .update(requests)
        .set({
          modelWidthMm: dimensions.widthMm,
          modelDepthMm: dimensions.depthMm,
          modelHeightMm: dimensions.heightMm,
          modelVolumeMm3: volumeMm3 ?? null,
          modelSurfaceAreaMm2: surfaceAreaMm2 ?? null,
          updatedAt: Date.now(),
        })
        .where(
          and(
            request,
            sourcePath === undefined ? undefined : eq(requests.filePath, sourcePath),
            pass &&
              notExists(
                tx
                  .select({ stage: assetGenerationJobs.stage })
                  .from(assetGenerationJobs)
                  .where(
                    and(
                      eq(assetGenerationJobs.workspaceId, workspaceId),
                      eq(assetGenerationJobs.requestId, id),
                      inArray(assetGenerationJobs.stage, pass),
                      eq(assetGenerationJobs.status, 'pending'),
                    ),
                  ),
              ),
          ),
        )
        .run()
    })
    if (written.changes === 0) return
    await this.backfillAutomaticPrinterAssignments([id])
  }

  async recordSourceImagePath(id: string, path: string | null) {
    await this.database
      .update(requests)
      .set({ sourceImagePath: path })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
      .run()
  }

  async completeAssetGeneration(id: string, generated: { thumbnailPath?: string; previewPath?: string }) {
    const workspaceId = await this.workspace()
    const now = Date.now()
    await this.database.transaction(async (tx) => {
      await tx
        .update(requests)
        .set({
          ...(generated.thumbnailPath ? { thumbnailPath: generated.thumbnailPath } : {}),
          ...(generated.previewPath ? { previewPath: generated.previewPath } : {}),
          assetsGeneratedAt: now,
          updatedAt: now,
        })
        .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
        .run()
      await tx
        .update(assetGenerationJobs)
        .set({ status: generated.thumbnailPath ? 'ready' : 'failed', finishedAt: now })
        .where(
          and(
            eq(assetGenerationJobs.workspaceId, workspaceId),
            eq(assetGenerationJobs.requestId, id),
            eq(assetGenerationJobs.stage, 'thumbnail'),
          ),
        )
        .run()
      await tx
        .update(assetGenerationJobs)
        .set({ status: generated.previewPath ? 'ready' : 'skipped', finishedAt: now })
        .where(
          and(
            eq(assetGenerationJobs.workspaceId, workspaceId),
            eq(assetGenerationJobs.requestId, id),
            eq(assetGenerationJobs.stage, 'preview'),
          ),
        )
        .run()
    })
  }

  async listPeople() {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select({ id: user.id, name: user.name, color: user.color })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, workspaceId))
        .orderBy(user.name, user.id)
        .all()
    ).map((row) => ({ id: row.id, name: row.name, color: row.color ?? undefined }))
  }

  async listUsers() {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select({ id: user.id, email: user.email, name: user.name, image: user.image, role: member.role })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, workspaceId))
        .orderBy(sql`CASE ${member.role} WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END`, sql`lower(${user.name})`)
        .all()
    ).map((row) => ({
      ...mapUserIdentity(row),
      role: workspaceAccess(row.role),
      workspaceRole: row.role,
    }))
  }

  async listMemberActivity() {
    const rows = await this.database
      .select({ userId: member.userId, lastActiveAt: member.lastActiveAt })
      .from(member)
      .where(and(eq(member.organizationId, await this.workspace()), isNotNull(member.lastActiveAt)))
      .all()
    return rows.flatMap((row) => (row.lastActiveAt ? [{ userId: row.userId, lastActiveAt: row.lastActiveAt.getTime() }] : []))
  }

  async recordMemberActivity(userId: string, now: number) {
    await this.database
      .update(member)
      .set({ lastActiveAt: new Date(now) })
      .where(
        and(
          eq(member.organizationId, await this.workspace()),
          eq(member.userId, userId),
          or(isNull(member.lastActiveAt), lte(member.lastActiveAt, new Date(now - MEMBER_ACTIVITY_INTERVAL_MS))),
        ),
      )
      .run()
  }

  async listAccounts() {
    const activity = this.database
      .select({ userId: authSession.userId, lastOnlineAt: max(authSession.updatedAt).as('last_online_at') })
      .from(authSession)
      .where(isNull(authSession.impersonatedBy))
      .groupBy(authSession.userId)
      .as('account_activity')
    const memberships = this.database
      .select({ userId: member.userId, workspaceCount: count(member.id).as('workspace_count') })
      .from(member)
      .groupBy(member.userId)
      .as('account_memberships')
    const managedWorkspaces = this.database
      .select({ ownerId: managedStorageEntitlements.ownerId, workspaceCount: count().as('managed_workspace_count') })
      .from(managedStorageEntitlements)
      .groupBy(managedStorageEntitlements.ownerId)
      .as('managed_workspaces')
    const [rows, subscriptionRows] = await Promise.all([
      this.database
        .select({
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          role: user.role,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
          lastOnlineAt: activity.lastOnlineAt,
          workspaceCount: memberships.workspaceCount,
          managedStorageWorkspaceCount: managedWorkspaces.workspaceCount,
          managedStoragePersistedBytes: managedStorageAccounts.persistedBytes,
          managedStorageReservedBytes: managedStorageAccounts.assetReservedBytes,
        })
        .from(user)
        .leftJoin(activity, eq(activity.userId, user.id))
        .leftJoin(memberships, eq(memberships.userId, user.id))
        .leftJoin(managedWorkspaces, eq(managedWorkspaces.ownerId, user.id))
        .leftJoin(managedStorageAccounts, eq(managedStorageAccounts.ownerId, user.id))
        .orderBy(sql`CASE ${user.role} WHEN 'super_admin' THEN 0 ELSE 1 END`, sql`lower(${user.name})`)
        .all(),
      this.database
        .select({ ownerId: subscription.referenceId, plan: subscription.plan })
        .from(subscription)
        .where(inArray(subscription.status, ACTIVE_SUBSCRIPTION_STATUSES))
        .all(),
    ])
    const plansByOwner = new Map<string, string[]>()
    for (const row of subscriptionRows) plansByOwner.set(row.ownerId, [...(plansByOwner.get(row.ownerId) ?? []), row.plan])
    return rows.map((row) => {
      const plan = highestStoragePlan(plansByOwner.get(row.id) ?? [])
      return {
        ...mapUserIdentity(row),
        role: row.role === 'super_admin' ? ('super_admin' as const) : ('requester' as const),
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        lastOnlineAt: row.lastOnlineAt?.getTime(),
        workspaceCount: row.workspaceCount ?? 0,
        plan,
        managedStorageUsedBytes: (row.managedStoragePersistedBytes ?? 0) + (row.managedStorageReservedBytes ?? 0),
        managedStorageQuotaBytes: storagePlans[plan].quotaBytes,
        managedStorageWorkspaceCount: row.managedStorageWorkspaceCount ?? 0,
      }
    })
  }

  async listAdminWorkspaces(workspaceId?: string): Promise<AdminWorkspace[]> {
    const [workspaceRows, memberRows, ownerRows, requestRows, jobRows, settingRows, printerRows, managedRows, subscriptionRows] =
      await Promise.all([
        this.database
          .select({
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            createdAt: organization.createdAt,
            personalOwnerId: organization.personalOwnerId,
          })
          .from(organization)
          .where(workspaceId ? eq(organization.id, workspaceId) : undefined)
          .orderBy(organization.createdAt)
          .all(),
        this.database
          .select({ workspaceId: member.organizationId, memberCount: count(member.id).as('member_count') })
          .from(member)
          .where(workspaceId ? eq(member.organizationId, workspaceId) : undefined)
          .groupBy(member.organizationId)
          .all(),
        this.database
          .select({
            workspaceId: member.organizationId,
            id: user.id,
            name: user.name,
            email: user.email,
            image: user.image,
          })
          .from(member)
          .innerJoin(user, eq(user.id, member.userId))
          .where(and(eq(member.role, 'owner'), workspaceId ? eq(member.organizationId, workspaceId) : undefined))
          .orderBy(user.name, user.id)
          .all(),
        this.database
          .select({
            workspaceId: requests.workspaceId,
            requestCount: count(requests.id).as('request_count'),
            copyCount: sql<number>`COALESCE(SUM(${requests.quantity}), 0)`.as('copy_count'),
            lastRequestAt: max(requests.updatedAt).as('last_request_at'),
          })
          .from(requests)
          .where(workspaceId ? eq(requests.workspaceId, workspaceId) : undefined)
          .groupBy(requests.workspaceId)
          .all(),
        this.database
          .select({
            workspaceId: assetGenerationJobs.workspaceId,
            activeJobCount: sql<number>`SUM(CASE WHEN ${assetGenerationJobs.status} IN ('pending', 'running') THEN 1 ELSE 0 END)`.as(
              'active_job_count',
            ),
            failedJobCount: sql<number>`SUM(CASE WHEN ${assetGenerationJobs.status} = 'failed' THEN 1 ELSE 0 END)`.as('failed_job_count'),
          })
          .from(assetGenerationJobs)
          .where(workspaceId ? eq(assetGenerationJobs.workspaceId, workspaceId) : undefined)
          .groupBy(assetGenerationJobs.workspaceId)
          .all(),
        this.database
          .select({ workspaceId: settings.workspaceId })
          .from(settings)
          .where(
            and(inArray(settings.key, ['storage', 'storageEncrypted']), workspaceId ? eq(settings.workspaceId, workspaceId) : undefined),
          )
          .all(),
        this.database
          .select({ workspaceId: printers.workspaceId, printerCount: count(printers.id).as('printer_count') })
          .from(printers)
          .where(and(isNull(printers.archivedAt), workspaceId ? eq(printers.workspaceId, workspaceId) : undefined))
          .groupBy(printers.workspaceId)
          .all(),
        this.database
          .select({
            workspaceId: managedStorageEntitlements.workspaceId,
            ownerId: managedStorageEntitlements.ownerId,
            persistedBytes: managedStorageUsage.persistedBytes,
            reservedBytes: managedStorageUsage.assetReservedBytes,
          })
          .from(managedStorageEntitlements)
          .leftJoin(managedStorageUsage, eq(managedStorageUsage.workspaceId, managedStorageEntitlements.workspaceId))
          .where(workspaceId ? eq(managedStorageEntitlements.workspaceId, workspaceId) : undefined)
          .all(),
        this.database
          .select({ ownerId: subscription.referenceId, plan: subscription.plan })
          .from(subscription)
          .where(inArray(subscription.status, ACTIVE_SUBSCRIPTION_STATUSES))
          .all(),
      ])

    const membersByWorkspace = new Map(memberRows.map((row) => [row.workspaceId, row.memberCount]))
    const ownersByWorkspace = new Map<string, AdminWorkspace['owners']>()
    for (const owner of ownerRows) {
      const owners = ownersByWorkspace.get(owner.workspaceId) ?? []
      owners.push({ ...mapUserIdentity(owner) })
      ownersByWorkspace.set(owner.workspaceId, owners)
    }
    const requestsByWorkspace = new Map(requestRows.map((row) => [row.workspaceId, row]))
    const jobsByWorkspace = new Map(jobRows.map((row) => [row.workspaceId, row]))
    const storageConfigured = new Set(settingRows.map((row) => row.workspaceId))
    const printerCounts = new Map(printerRows.map((row) => [row.workspaceId, row.printerCount]))
    const plansByOwner = new Map<string, string[]>()
    for (const row of subscriptionRows) plansByOwner.set(row.ownerId, [...(plansByOwner.get(row.ownerId) ?? []), row.plan])
    const managedByWorkspace = new Map(
      managedRows.map((row) => {
        const plan = highestStoragePlan(plansByOwner.get(row.ownerId) ?? [])
        return [
          row.workspaceId,
          {
            ownerId: row.ownerId,
            usedBytes: (row.persistedBytes ?? 0) + (row.reservedBytes ?? 0),
            plan,
            quotaBytes: storagePlans[plan].quotaBytes,
          },
        ] as const
      }),
    )

    return workspaceRows.map((workspace) => {
      const request = requestsByWorkspace.get(workspace.id)
      const jobs = jobsByWorkspace.get(workspace.id)
      return {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        createdAt: workspace.createdAt.getTime(),
        personal: workspace.personalOwnerId !== null,
        owners: ownersByWorkspace.get(workspace.id) ?? [],
        memberCount: membersByWorkspace.get(workspace.id) ?? 0,
        requestCount: request?.requestCount ?? 0,
        copyCount: request?.copyCount ?? 0,
        lastRequestAt: request?.lastRequestAt ?? undefined,
        printerCount: printerCounts.get(workspace.id) ?? 0,
        storageConfigured: storageConfigured.has(workspace.id),
        managedStorage: managedByWorkspace.get(workspace.id),
        activeJobCount: jobs?.activeJobCount ?? 0,
        failedJobCount: jobs?.failedJobCount ?? 0,
      }
    })
  }

  async getAdminAccountDetails(id: string): Promise<AdminAccountDetails | undefined> {
    const activity = this.database
      .select({ userId: authSession.userId, lastOnlineAt: max(authSession.updatedAt).as('last_online_at') })
      .from(authSession)
      .where(isNull(authSession.impersonatedBy))
      .groupBy(authSession.userId)
      .as('account_activity')
    const memberships = this.database
      .select({ userId: member.userId, workspaceCount: count(member.id).as('workspace_count') })
      .from(member)
      .groupBy(member.userId)
      .as('account_memberships')
    const accountRow = await this.database
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
        role: user.role,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        lastOnlineAt: activity.lastOnlineAt,
        workspaceCount: memberships.workspaceCount,
      })
      .from(user)
      .leftJoin(activity, eq(activity.userId, user.id))
      .leftJoin(memberships, eq(memberships.userId, user.id))
      .where(eq(user.id, id))
      .get()
    if (!accountRow) return undefined

    const [providers, workspaces, subscriptionRow, entitlementCount, usage, plan] = await Promise.all([
      this.database
        .select({ provider: authAccount.providerId })
        .from(authAccount)
        .where(eq(authAccount.userId, id))
        .orderBy(authAccount.providerId)
        .all(),
      this.listWorkspacesForUser(id),
      this.managedStorageSubscription(id),
      this.managedStorageEntitlementCount(id),
      this.database.select().from(managedStorageAccounts).where(eq(managedStorageAccounts.ownerId, id)).get(),
      this.managedStoragePlan(id),
    ])
    const managedStorageUsedBytes = (usage?.persistedBytes ?? 0) + (usage?.assetReservedBytes ?? 0)
    return {
      ...mapUserIdentity(accountRow),
      role: accountRow.role === 'super_admin' ? 'super_admin' : 'requester',
      createdAt: accountRow.createdAt.getTime(),
      updatedAt: accountRow.updatedAt.getTime(),
      lastOnlineAt: accountRow.lastOnlineAt?.getTime(),
      workspaceCount: accountRow.workspaceCount ?? 0,
      plan,
      managedStorageUsedBytes,
      managedStorageQuotaBytes: storagePlans[plan].quotaBytes,
      managedStorageWorkspaceCount: entitlementCount,
      emailVerified: accountRow.emailVerified,
      twoFactorEnabled: accountRow.twoFactorEnabled,
      authProviders: [...new Set(providers.map(({ provider }) => provider))],
      workspaces,
      managedStorage:
        entitlementCount > 0
          ? {
              plan,
              usedBytes: managedStorageUsedBytes,
              quotaBytes: storagePlans[plan].quotaBytes,
            }
          : undefined,
      subscription: subscriptionRow
        ? {
            status: subscriptionRow.status,
            periodEnd: subscriptionRow.periodEnd?.getTime(),
            trialEnd: subscriptionRow.trialEnd?.getTime(),
            cancelAt: subscriptionRow.cancelAt?.getTime(),
            cancelAtPeriodEnd: subscriptionRow.cancelAtPeriodEnd,
            billingInterval: subscriptionRow.billingInterval ?? undefined,
          }
        : undefined,
    }
  }

  async userExists(userId: string) {
    return Boolean(await this.database.select({ id: user.id }).from(user).where(eq(user.id, userId)).get())
  }

  async accountExists(email: string) {
    return Boolean(
      await this.database
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, normalizeEmail(email)))
        .get(),
    )
  }

  async getDeploymentSetting<T>(key: string): Promise<T | undefined> {
    const row = await this.database
      .select({ value: deploymentSettings.valueJson })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.key, key))
      .get()
    return row ? (JSON.parse(row.value) as T) : undefined
  }

  async setDeploymentSetting(key: string, value: unknown) {
    const values = { key, valueJson: JSON.stringify(value), updatedAt: Date.now() }
    await this.database.insert(deploymentSettings).values(values).onConflictDoUpdate({ target: deploymentSettings.key, set: values }).run()
  }

  async queueManagedStorageDeletion(workspaceId: string) {
    await this.updateManagedStorageDeletionQueue((workspaceIds) =>
      workspaceIds.includes(workspaceId) ? workspaceIds : [...workspaceIds, workspaceId],
    )
  }

  async completeManagedStorageDeletion(workspaceId: string) {
    await this.updateManagedStorageDeletionQueue((workspaceIds) => workspaceIds.filter((id) => id !== workspaceId))
  }

  async managedStorageDeletionQueue() {
    return (await this.getDeploymentSetting<string[]>(MANAGED_STORAGE_DELETION_QUEUE)) ?? []
  }

  private async updateManagedStorageDeletionQueue(update: (workspaceIds: string[]) => string[]) {
    await this.database.transaction(async (tx) => {
      const initial = {
        key: MANAGED_STORAGE_DELETION_QUEUE,
        valueJson: '[]',
        updatedAt: Date.now(),
      }
      await tx.insert(deploymentSettings).values(initial).onConflictDoNothing().run()
      await tx
        .update(deploymentSettings)
        .set({ valueJson: sql`${deploymentSettings.valueJson}` })
        .where(eq(deploymentSettings.key, MANAGED_STORAGE_DELETION_QUEUE))
        .run()
      const row = await tx
        .select({ valueJson: deploymentSettings.valueJson })
        .from(deploymentSettings)
        .where(eq(deploymentSettings.key, MANAGED_STORAGE_DELETION_QUEUE))
        .get()
      const valueJson = JSON.stringify(update(row ? (JSON.parse(row.valueJson) as string[]) : []))
      await tx
        .update(deploymentSettings)
        .set({ valueJson, updatedAt: Date.now() })
        .where(eq(deploymentSettings.key, MANAGED_STORAGE_DELETION_QUEUE))
        .run()
    })
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    return await this.getSettingFrom<T>(this.database, key)
  }

  async listAssetMigrations() {
    return (
      await this.database
        .select({ id: assetMigrations.id })
        .from(assetMigrations)
        .where(eq(assetMigrations.workspaceId, await this.workspace()))
        .orderBy(assetMigrations.id)
        .all()
    ).map(({ id }) => id)
  }

  async recordAssetMigration(id: string) {
    await this.database
      .insert(assetMigrations)
      .values({ workspaceId: await this.workspace(), id, appliedAt: Date.now() })
      .onConflictDoNothing()
      .run()
  }

  async setSetting(key: string, value: unknown) {
    await this.setSettingWith(this.database, key, value)
  }

  async deleteSetting(key: string) {
    await this.database
      .delete(settings)
      .where(and(eq(settings.workspaceId, await this.workspace()), eq(settings.key, key)))
      .run()
  }

  async setSettings(values: Record<string, unknown>, deleteKeys: string[] = []) {
    await this.database.transaction(async (tx) => {
      await this.setSettingsWith(tx, values, deleteKeys)
    })
  }

  async setSettingsAndReleaseManagedStorage(values: Record<string, unknown>, deleteKeys: string[] = []) {
    await this.managedStorageTransaction(async (tx) => {
      await this.releaseManagedStorageWith(tx)
      await this.setSettingsWith(tx, values, deleteKeys)
    })
  }

  async appendUsageEvents(events: UsageEvent[]) {
    if (events.length === 0) return
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => await this.insertUsageEvents(tx, workspaceId, events))
  }

  async appendUsageBackfill(events: UsageEvent[]) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const recorded = new Set(await this.usageRequestIdsWith(tx, workspaceId))
      const fresh = events.filter((event) => event.requestId && !recorded.has(event.requestId))
      await this.insertUsageEvents(tx, workspaceId, fresh)
      return fresh
    })
  }

  async usageRequestIds() {
    return await this.usageRequestIdsWith(this.database, await this.workspace())
  }

  private async usageRequestIdsWith(database: DatabaseExecutor, workspaceId: string) {
    const rows = await database
      .selectDistinct({ requestId: usageEvents.requestId })
      .from(usageEvents)
      .where(and(eq(usageEvents.workspaceId, workspaceId), isNotNull(usageEvents.requestId), isNull(usageEvents.undoneAt)))
      .all()
    return rows.flatMap(({ requestId }) => (requestId ? [requestId] : []))
  }

  /** Inserts in slices, since a backfill of a whole history would exceed the bound parameters one statement may carry. */
  private async insertUsageEvents(tx: DatabaseTransaction, workspaceId: string, events: UsageEvent[]) {
    for (let start = 0; start < events.length; start += USAGE_INSERT_BATCH) {
      await tx
        .insert(usageEvents)
        .values(events.slice(start, start + USAGE_INSERT_BATCH).map((event) => ({ ...event, workspaceId })))
        .run()
    }
  }

  async listUsage(filters: UsageFilters) {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select()
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.workspaceId, workspaceId),
          filters.requestId === undefined ? undefined : eq(usageEvents.requestId, filters.requestId),
          filters.consumableId === undefined ? undefined : eq(usageEvents.consumableId, filters.consumableId),
          filters.printerId === undefined ? undefined : eq(usageEvents.printerId, filters.printerId),
          filters.equipmentId === undefined ? undefined : eq(usageEvents.equipmentId, filters.equipmentId),
          filters.from === undefined ? undefined : gte(usageEvents.createdAt, filters.from),
          filters.to === undefined ? undefined : lt(usageEvents.createdAt, filters.to),
          filters.includeUndone ? undefined : isNull(usageEvents.undoneAt),
        ),
      )
      .orderBy(desc(usageEvents.createdAt), desc(usageEvents.id))
      .limit(Math.min(filters.limit ?? MAX_USAGE_LIST, MAX_USAGE_LIST))
      .all()
    return rows.map(mapUsageEvent)
  }

  async copyStageHistory(since: number) {
    const workspaceId = await this.workspace()
    const changedSince = this.database
      .select({ requestId: copyStageChanges.requestId })
      .from(copyStageChanges)
      .where(and(eq(copyStageChanges.workspaceId, workspaceId), gte(copyStageChanges.changedAt, since)))
    const createdSince = this.database
      .select({ id: requests.id })
      .from(requests)
      .where(and(eq(requests.workspaceId, workspaceId), gte(requests.createdAt, since)))
    const rows = await this.database
      .select()
      .from(copyStageChanges)
      .where(
        and(
          eq(copyStageChanges.workspaceId, workspaceId),
          or(inArray(copyStageChanges.requestId, changedSince), inArray(copyStageChanges.requestId, createdSince)),
        ),
      )
      .orderBy(copyStageChanges.changedAt, copyStageChanges.id)
      .all()
    return rows.map((row): CopyStageChange => ({
      requestId: row.requestId,
      ...(row.fromStatus !== null && { from: row.fromStatus }),
      ...(row.toStatus !== null && { to: row.toStatus }),
      copies: row.copies,
      at: row.changedAt,
    }))
  }

  async copyStageLogStart() {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select({ first: sql<number | null>`min(${copyStageChanges.changedAt})`.mapWith(Number) })
      .from(copyStageChanges)
      .where(eq(copyStageChanges.workspaceId, workspaceId))
      .get()
    return row?.first ?? undefined
  }

  async stockTotals() {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        consumableId: usageEvents.consumableId,
        kind: usageEvents.kind,
        unit: usageEvents.unit,
        amount: sql<number>`coalesce(sum(${usageEvents.amount}), 0)`.mapWith(Number),
      })
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.workspaceId, workspaceId),
          isNotNull(usageEvents.consumableId),
          isNull(usageEvents.undoneAt),
          eq(usageEvents.estimated, false),
        ),
      )
      .groupBy(usageEvents.consumableId, usageEvents.kind, usageEvents.unit)
      .all()
    return rows.flatMap(({ consumableId, ...total }) => (consumableId ? [{ consumableId, ...total }] : []))
  }

  async maintenanceTotals(): Promise<MaintenanceTotals> {
    const workspaceId = await this.workspace()
    const runMinutes = sql<number>`coalesce(sum(${usageEvents.amount}), 0)`.mapWith(Number)
    // A left join's unmatched row has no ID, and must not count as a plate; a plate run counts once for all its prints.
    const runPlates =
      sql<number>`coalesce(sum(case when ${usageEvents.id} is null or ${usageEvents.plateId} is not null then 0 else coalesce(${usageEvents.copies}, 1) end), 0) + count(distinct ${usageEvents.plateId})`.mapWith(
        Number,
      )
    const runs = and(
      eq(usageEvents.workspaceId, workspaceId),
      eq(usageEvents.kind, 'use'),
      eq(usageEvents.stage, 'printing'),
      eq(usageEvents.unit, 'minute'),
      isNull(usageEvents.consumableId),
      // A deleted part's own wear keeps its minutes but loses its ID, so it would otherwise read as the printer's run.
      isNull(usageEvents.deletedItemKind),
      isNotNull(usageEvents.printerId),
      isNull(usageEvents.undoneAt),
    )
    const printerRows = await this.database
      .select({ printerId: usageEvents.printerId, estimated: usageEvents.estimated, minutes: runMinutes, plates: runPlates })
      .from(usageEvents)
      .where(runs)
      .groupBy(usageEvents.printerId, usageEvents.estimated)
      .all()
    const lastReplacements = this.database
      .select({
        printerId: usageEvents.printerId,
        consumableId: usageEvents.consumableId,
        replacedAt: sql<number>`max(${usageEvents.createdAt})`.mapWith(Number).as('replaced_at'),
      })
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.workspaceId, workspaceId),
          eq(usageEvents.kind, 'replace'),
          isNotNull(usageEvents.printerId),
          isNotNull(usageEvents.consumableId),
          isNull(usageEvents.undoneAt),
        ),
      )
      .groupBy(usageEvents.printerId, usageEvents.consumableId)
      .as('last_replacements')
    const replacementRows = await this.database
      .select({
        printerId: lastReplacements.printerId,
        consumableId: lastReplacements.consumableId,
        replacedAt: lastReplacements.replacedAt,
        minutes: runMinutes,
        plates: runPlates,
      })
      .from(lastReplacements)
      .leftJoin(
        usageEvents,
        and(
          runs,
          eq(usageEvents.estimated, false),
          eq(usageEvents.printerId, lastReplacements.printerId),
          sql`${usageEvents.createdAt} > ${lastReplacements.replacedAt}`,
        ),
      )
      .groupBy(lastReplacements.printerId, lastReplacements.consumableId, sql`${lastReplacements.replacedAt}`)
      .all()
    const byPrinter = new Map<string, MaintenanceTotals['printers'][number]>()
    for (const { printerId, estimated, ...total } of printerRows) {
      if (!printerId) continue
      const entry = byPrinter.get(printerId) ?? { printerId, all: { minutes: 0, plates: 0 }, recorded: { minutes: 0, plates: 0 } }
      entry.all = { minutes: entry.all.minutes + total.minutes, plates: entry.all.plates + total.plates }
      if (!estimated) entry.recorded = total
      byPrinter.set(printerId, entry)
    }
    return {
      printers: [...byPrinter.values()],
      replacements: replacementRows.flatMap(({ printerId, consumableId, replacedAt, ...since }) =>
        printerId && consumableId ? [{ printerId, consumableId, replacedAt, since }] : [],
      ),
    }
  }

  async recentStockUse(since: number) {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        consumableId: usageEvents.consumableId,
        unit: usageEvents.unit,
        used: sql<number>`coalesce(sum(case when ${usageEvents.kind} in ('use', 'waste', 'replace') and ${usageEvents.createdAt} >= ${since} then ${usageEvents.amount} else 0 end), 0)`.mapWith(
          Number,
        ),
        firstAt: sql<number>`min(${usageEvents.createdAt})`.mapWith(Number),
      })
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.workspaceId, workspaceId),
          isNotNull(usageEvents.consumableId),
          isNull(usageEvents.undoneAt),
          eq(usageEvents.estimated, false),
        ),
      )
      .groupBy(usageEvents.consumableId, usageEvents.unit)
      .all()
    return rows.flatMap(({ consumableId, ...use }) => (consumableId ? [{ consumableId, ...use }] : []))
  }

  async chargedPrints(currency: PriceCalculatorCurrency) {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        requestId: requests.id,
        amount: requests.chargedAmount,
        currency: requests.chargedCurrency,
        cost: sql<number>`coalesce(sum(${usageEvents.amount} * ${usageEvents.unitPrice}), 0)`.mapWith(Number),
        finishedAt: max(usageEvents.createdAt),
      })
      .from(requests)
      .leftJoin(
        usageEvents,
        and(
          eq(usageEvents.workspaceId, requests.workspaceId),
          eq(usageEvents.requestId, requests.id),
          isNull(usageEvents.undoneAt),
          inArray(usageEvents.kind, ['use', 'waste', 'replace']),
          or(isNull(usageEvents.currency), eq(usageEvents.currency, currency)),
        ),
      )
      .where(and(eq(requests.workspaceId, workspaceId), isNotNull(requests.chargedAmount), isNotNull(requests.chargedCurrency)))
      .groupBy(requests.id, requests.chargedAmount, requests.chargedCurrency)
      .all()
    return rows.flatMap(({ requestId, amount, currency: charged, cost, finishedAt }) =>
      amount === null || charged === null
        ? []
        : [
            {
              requestId,
              charged: { amount, currency: charged as PriceCalculatorCurrency },
              cost,
              ...(finishedAt !== null && { finishedAt }),
            },
          ],
    )
  }

  async undoUsageTransaction(transactionId: string, undoneAt: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => await this.undoUsageWith(tx, workspaceId, transactionId, undoneAt))
  }

  async replaceUsageTransaction(transactionId: string, events: UsageEvent[], undoneAt: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      if (!(await this.undoUsageWith(tx, workspaceId, transactionId, undoneAt))) return false
      await this.insertUsageEvents(tx, workspaceId, events)
      return true
    })
  }

  private async undoUsageWith(tx: DatabaseExecutor, workspaceId: string, transactionId: string, undoneAt: number) {
    const undone = (
      await tx
        .update(usageEvents)
        .set({ undoneAt })
        .where(and(eq(usageEvents.workspaceId, workspaceId), eq(usageEvents.transactionId, transactionId), isNull(usageEvents.undoneAt)))
        .run()
    ).changes
    await tx
      .update(usageEvents)
      .set({ undoneAt: null, supersededBy: null })
      .where(and(eq(usageEvents.workspaceId, workspaceId), eq(usageEvents.supersededBy, transactionId)))
      .run()
    const recorded = and(eq(plates.workspaceId, workspaceId), eq(plates.transactionId, transactionId))
    const plate = await tx.select({ id: plates.id }).from(plates).where(recorded).get()
    if (plate) {
      await tx
        .update(plates)
        .set({ ...UNRECORDED_PLATE, updatedAt: undoneAt })
        .where(recorded)
        .run()
      await tx
        .update(plateItems)
        .set({ amount: null, minutes: null })
        .where(and(eq(plateItems.workspaceId, workspaceId), eq(plateItems.plateId, plate.id)))
        .run()
    }
    return undone
  }

  async printingUsage(requestIds: string[]) {
    return await this.printingUsageWith(this.database, await this.workspace(), requestIds)
  }

  private async printingUsageWith(database: DatabaseExecutor, workspaceId: string, requestIds: string[]) {
    if (requestIds.length === 0) return []
    const rows = await database
      .select()
      .from(usageEvents)
      .where(
        and(
          eq(usageEvents.workspaceId, workspaceId),
          inArray(usageEvents.requestId, requestIds),
          eq(usageEvents.stage, 'printing'),
          eq(usageEvents.kind, 'use'),
        ),
      )
      .all()
    return rows.map(mapUsageEvent)
  }

  async plateMaterialUse(transactionIds: string[]): Promise<PlateMaterialUse[]> {
    const workspaceId = await this.workspace()
    const uses: PlateMaterialUse[] = []
    for (let start = 0; start < transactionIds.length; start += USAGE_INSERT_BATCH) {
      const rows = await this.database
        .select({
          transactionId: usageEvents.transactionId,
          requestId: usageEvents.requestId,
          consumableId: usageEvents.consumableId,
          deletedItemName: usageEvents.deletedItemName,
          amount: sql<number>`coalesce(sum(${usageEvents.amount}), 0)`.mapWith(Number),
        })
        .from(usageEvents)
        .where(
          and(
            eq(usageEvents.workspaceId, workspaceId),
            inArray(usageEvents.transactionId, transactionIds.slice(start, start + USAGE_INSERT_BATCH)),
            isNotNull(usageEvents.plateId),
            inArray(usageEvents.unit, ['g', 'ml']),
            isNull(usageEvents.undoneAt),
          ),
        )
        .groupBy(usageEvents.transactionId, usageEvents.requestId, usageEvents.consumableId, usageEvents.deletedItemName)
        .all()
      for (const { requestId, consumableId, deletedItemName, ...use } of rows)
        uses.push({
          ...use,
          ...(requestId && { requestId }),
          ...(consumableId && { consumableId }),
          ...(deletedItemName && { deletedItemName }),
        })
    }
    return uses
  }

  async listPlates() {
    return await this.platesWith(this.database, await this.workspace())
  }

  async recordedPlateItems(limit: number) {
    const workspaceId = await this.workspace()
    const ownFigures = and(isNotNull(plates.unit), or(eq(plates.method, 'measured'), eq(plates.otherAmount, 0)))
    // Picking the latest plates first by number keeps the read on the plate index however long the history grows.
    const recentPlates = this.database
      .select({ id: plates.id })
      .from(plates)
      .where(and(eq(plates.workspaceId, workspaceId), ownFigures))
      .orderBy(desc(plates.number))
      .limit(limit)
    const rows = await this.database
      .select({
        printerId: plates.printerId,
        method: plates.method,
        unit: plates.unit,
        otherAmount: plates.otherAmount,
        plateMinutes: plates.minutes,
        requestId: plateItems.requestId,
        modelRevision: plateItems.modelRevision,
        modelRevisionVerified: plateItems.modelRevisionVerified,
        copies: plateItems.copies,
        amount: plateItems.amount,
        minutes: plateItems.minutes,
        modelVolumeMm3: requests.modelVolumeMm3,
        modelSurfaceAreaMm2: requests.modelSurfaceAreaMm2,
        modelHeightMm: requests.modelHeightMm,
        materialId: requests.materialId,
      })
      .from(plateItems)
      .innerJoin(plates, and(eq(plates.workspaceId, plateItems.workspaceId), eq(plates.id, plateItems.plateId)))
      .innerJoin(requests, and(eq(requests.workspaceId, plateItems.workspaceId), eq(requests.id, plateItems.requestId)))
      // A print counts only while its request still has the model it printed: a later model's geometry and slicer
      // estimate say nothing of the earlier one's figures.
      .where(
        and(
          eq(plateItems.workspaceId, workspaceId),
          inArray(plateItems.plateId, recentPlates),
          eq(plateItems.modelRevision, requests.modelRevision),
        ),
      )
      .all()
    return rows.flatMap(
      ({
        method,
        unit,
        otherAmount,
        plateMinutes,
        printerId,
        amount,
        minutes,
        modelVolumeMm3,
        modelSurfaceAreaMm2,
        modelHeightMm,
        materialId,
        ...row
      }) =>
        method && unit
          ? [
              {
                ...row,
                method,
                unit,
                otherAmount: otherAmount ?? 0,
                ...(plateMinutes !== null && { plateMinutes }),
                ...(printerId !== null && { printerId }),
                ...(amount !== null && { amount }),
                ...(minutes !== null && { minutes }),
                ...(modelVolumeMm3 !== null && { modelVolumeMm3 }),
                ...(modelSurfaceAreaMm2 !== null && { modelSurfaceAreaMm2 }),
                ...(modelHeightMm !== null && { modelHeightMm }),
                ...(materialId !== null && { materialId }),
              },
            ]
          : [],
    )
  }

  private async platesWith(database: DatabaseExecutor, workspaceId: string, id?: string) {
    const rows = await database
      .select()
      .from(plates)
      .where(and(eq(plates.workspaceId, workspaceId), id === undefined ? undefined : eq(plates.id, id)))
      .orderBy(desc(plates.number))
      .all()
    if (rows.length === 0) return []
    const items = await database
      .select()
      .from(plateItems)
      .where(
        and(
          eq(plateItems.workspaceId, workspaceId),
          inArray(
            plateItems.plateId,
            rows.map((row) => row.id),
          ),
        ),
      )
      .all()
    return rows.map((row) =>
      mapPlate(
        row,
        items.filter((item) => item.plateId === row.id),
      ),
    )
  }

  async createPlate(plate: NewPlate, moves: CopyMove[] = []) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      await this.assertNoActiveOperation(tx, moves)
      const last = await tx
        .select({ number: sql<number>`coalesce(max(${plates.number}), 0)`.mapWith(Number) })
        .from(plates)
        .where(eq(plates.workspaceId, workspaceId))
        .get()
      await tx
        .insert(plates)
        .values({
          id: plate.id,
          workspaceId,
          number: (last?.number ?? 0) + 1,
          printerId: plate.printerId ?? null,
          otherStuff: plate.otherStuff,
          statusId: plate.stage ?? null,
          startedAt: plate.stage ? plate.createdAt : null,
          createdAt: plate.createdAt,
          updatedAt: plate.createdAt,
        })
        .run()
      // Each item keeps the model revision it was built from, so its recorded figures stop counting once the model changes.
      const revisions = await tx
        .select({ id: requests.id, modelRevision: requests.modelRevision })
        .from(requests)
        .where(
          and(
            eq(requests.workspaceId, workspaceId),
            inArray(
              requests.id,
              plate.items.map(({ requestId }) => requestId),
            ),
          ),
        )
        .all()
      const revisionOf = new Map(revisions.map(({ id, modelRevision }) => [id, modelRevision]))
      await tx
        .insert(plateItems)
        .values(
          plate.items.map(({ requestId, copies }) => ({
            workspaceId,
            plateId: plate.id,
            requestId,
            copies,
            modelRevision: revisionOf.get(requestId) ?? 0,
            // The `requests_model_revision` trigger raises the revision on every model change from now on, so an estimate
            // of the revision read here is of the model the plate prints. A plate stored before it keeps false.
            modelRevisionVerified: true,
          })),
        )
        .run()
      await this.moveCards(tx, moves, 'invalid move')
      // A running plate's prints print on its printer, so the board shows them on its station. Assigned after the
      // copies move, in the order every copy move locks its rows (stages, then the request), so the two cannot
      // deadlock; receivers hear the new printer from the request.updated that follows the move's events.
      if (plate.stage && plate.printerId) {
        const plated = and(
          eq(requests.workspaceId, workspaceId),
          inArray(
            requests.id,
            plate.items.map(({ requestId }) => requestId),
          ),
        )
        const reassigned = (await tx.select({ id: requests.id, printerId: requests.printerId }).from(requests).where(plated).all())
          .filter((request) => request.printerId !== plate.printerId)
          .map(({ id }) => id)
        await tx.update(requests).set({ printerId: plate.printerId, automaticPrinterAssignment: false }).where(plated).run()
        for (const id of reassigned) await this.recordRequestEvent(tx, 'request.updated', id)
      }
      return (await this.platesWith(tx, workspaceId, plate.id))[0]
    })
  }

  async movePlate(id: string, moves: CopyMove[], stage: PlateRunStage | undefined, at: number) {
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      await this.assertNoActiveOperation(tx, moves)
      const plate = await tx
        .select({ number: plates.number, printerId: plates.printerId, stage: plates.statusId })
        .from(plates)
        .where(and(eq(plates.workspaceId, workspaceId), eq(plates.id, id)))
        .get()
      await this.moveCards(tx, moves, 'invalid move')
      const from = plate?.stage
      const to = moves[0]?.to
      if (plate && from && to)
        await this.recordWebhookEvents(tx, ['plate.finished', 'plate.failed'], async () => {
          const event = plateMoveEvent(
            { id, number: plate.number, printerId: plate.printerId ?? undefined },
            from,
            to,
            moves.map((move) => ({ requestId: move.id, count: move.count })),
          )
          return event ? [event] : []
        })
      await tx
        .update(plates)
        .set({ statusId: stage ?? null, updatedAt: at })
        .where(and(eq(plates.workspaceId, workspaceId), eq(plates.id, id)))
        .run()
    })
  }

  async updatePrintSkips(
    jobId: string,
    expected: PrintSkips | undefined,
    skips: PrintSkips,
    returned?: { plateId: string; moves: CopyMove[] },
  ) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const [stored] = await tx
        .select({ skips: printJobs.skips })
        .from(printJobs)
        .where(and(eq(printJobs.workspaceId, workspaceId), eq(printJobs.id, jobId)))
        .all()
      if (!stored || stored.skips !== (expected ? JSON.stringify(expected) : null)) return false
      const { plateId, moves } = returned ?? { plateId: '', moves: [] }
      if (moves.length) {
        // The copies leave the stage the plate stood in when they were planned, or none move.
        const [plate] = await tx
          .select({ stage: plates.statusId })
          .from(plates)
          .where(and(eq(plates.workspaceId, workspaceId), eq(plates.id, plateId)))
          .all()
        if (!plate?.stage || moves.some(({ from }) => from !== plate.stage)) return false
      }
      await this.assertNoActiveOperation(tx, moves)
      await this.moveCards(tx, moves, 'invalid move')
      for (const { id: requestId, count: copies } of moves) {
        const item = and(eq(plateItems.workspaceId, workspaceId), eq(plateItems.plateId, plateId), eq(plateItems.requestId, requestId))
        await tx
          .delete(plateItems)
          .where(and(item, lte(plateItems.copies, copies)))
          .run()
        await tx
          .update(plateItems)
          .set({ copies: sql`${plateItems.copies} - ${copies}` })
          .where(item)
          .run()
      }
      await tx
        .update(printJobs)
        .set({ skips: JSON.stringify(skips) })
        .where(and(eq(printJobs.workspaceId, workspaceId), eq(printJobs.id, jobId)))
        .run()
      return true
    })
  }

  async endPlateRuns(at: number) {
    const ended = await this.database
      .update(plates)
      .set({ statusId: null, updatedAt: at })
      .where(and(eq(plates.workspaceId, await this.workspace()), isNotNull(plates.statusId)))
      .run()
    return ended.changes
  }

  async listPrintJobs() {
    const rows = await this.database
      .select()
      .from(printJobs)
      .where(eq(printJobs.workspaceId, await this.workspace()))
      .orderBy(desc(printJobs.receivedAt))
      .limit(MAX_PRINT_JOBS)
      .all()
    return rows.map(mapPrintJob)
  }

  async insertPrintJob(job: PrintJob) {
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      await tx
        .insert(printJobs)
        .values({
          ...printJobRow(job),
          id: job.id,
          workspaceId,
          printerName: job.printerName,
          outcome: job.outcome,
          receivedAt: job.receivedAt,
        })
        .run()
      const kept = tx
        .select({ id: printJobs.id })
        .from(printJobs)
        .where(eq(printJobs.workspaceId, workspaceId))
        .orderBy(desc(printJobs.receivedAt), desc(printJobs.id))
        .limit(MAX_PRINT_JOBS)
      await tx
        .delete(printJobs)
        .where(and(eq(printJobs.workspaceId, workspaceId), notInArray(printJobs.id, kept)))
        .run()
    })
  }

  async updatePrintJob(id: string, changes: PrintJobChanges) {
    const columns = { ...printJobRow(changes), printerName: changes.printerName, outcome: changes.outcome, receivedAt: changes.receivedAt }
    await this.database
      .update(printJobs)
      .set(Object.fromEntries(Object.keys(changes).map((key) => [key, columns[key as keyof typeof columns]])))
      .where(and(eq(printJobs.workspaceId, await this.workspace()), eq(printJobs.id, id)))
      .run()
  }

  async deletePlate(id: string, undoneAt: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const [plate] = await this.platesWith(tx, workspaceId, id)
      if (!plate) return false
      if (plate.recording) await this.undoUsageWith(tx, workspaceId, plate.recording.transactionId, undoneAt)
      await tx
        .update(printJobs)
        .set({ plateId: null })
        .where(and(eq(printJobs.workspaceId, workspaceId), eq(printJobs.plateId, id)))
        .run()
      await tx
        .delete(plates)
        .where(and(eq(plates.workspaceId, workspaceId), eq(plates.id, id)))
        .run()
      return true
    })
  }

  async recordPlate(
    id: string,
    at: number,
    record: (
      plate: Plate,
      printing: UsageEvent[],
    ) => { recording: PlateRecording; items: PlateItem[]; events: UsageEvent[]; superseded: string[] },
    when?: (plate: Plate) => boolean,
    printJobId?: string,
  ) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      // Recording reads the prints' usage and replaces some of it, so two recordings must not interleave.
      await this.lockWorkspace(tx, workspaceId)
      let [plate] = await this.platesWith(tx, workspaceId, id)
      if (!plate || (when && !when(plate))) return undefined
      if (plate.recording) {
        await this.undoUsageWith(tx, workspaceId, plate.recording.transactionId, at)
        ;[plate] = await this.platesWith(tx, workspaceId, id)
      }
      const printing = await this.printingUsageWith(
        tx,
        workspaceId,
        plate.items.map(({ requestId }) => requestId),
      )
      const { recording, items, events, superseded } = record(plate, printing)
      for (let start = 0; start < superseded.length; start += USAGE_INSERT_BATCH) {
        await tx
          .update(usageEvents)
          .set({ undoneAt: at, supersededBy: recording.transactionId })
          .where(
            and(
              eq(usageEvents.workspaceId, workspaceId),
              inArray(usageEvents.id, superseded.slice(start, start + USAGE_INSERT_BATCH)),
              isNull(usageEvents.undoneAt),
            ),
          )
          .run()
      }
      await this.insertUsageEvents(tx, workspaceId, events)
      await tx
        .update(plates)
        .set({ ...recording, updatedAt: at })
        .where(and(eq(plates.workspaceId, workspaceId), eq(plates.id, id)))
        .run()
      for (const item of items)
        await tx
          .update(plateItems)
          .set({ amount: item.amount ?? null, minutes: item.minutes ?? null })
          .where(and(eq(plateItems.workspaceId, workspaceId), eq(plateItems.plateId, id), eq(plateItems.requestId, item.requestId)))
          .run()
      if (printJobId)
        await tx
          .update(printJobs)
          .set({ transactionId: recording.transactionId })
          .where(and(eq(printJobs.workspaceId, workspaceId), eq(printJobs.id, printJobId)))
          .run()
      return (await this.platesWith(tx, workspaceId, id))[0]
    })
  }

  /** Gives a request a new tracking token, which ends the old link; undefined when the workspace has no such request. */
  async rotateTrackingToken(id: string) {
    const trackingToken = newTrackingToken()
    const updated = await this.database
      .update(requests)
      .set({ trackingToken })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
      .returning({ id: requests.id })
      .all()
    return updated.length ? trackingToken : undefined
  }

  async contactRequesterKeys() {
    const rows = await this.database
      .select({ email: requests.contactEmail, id: sql<string>`min(${requests.id})` })
      .from(requests)
      .where(and(eq(requests.workspaceId, await this.workspace()), isNotNull(requests.contactEmail)))
      .groupBy(requests.contactEmail)
      .all()
    return new Map(rows.flatMap(({ email, id }) => (email ? [[email, id] as const] : [])))
  }

  async claimStageEmail(requestId: string, stage: StageEmail, now: number, windowMs: number) {
    const claimed = await this.database
      .insert(requestStageEmails)
      .values({ workspaceId: await this.workspace(), requestId, stage, sentAt: now })
      .onConflictDoUpdate({
        target: [requestStageEmails.workspaceId, requestStageEmails.requestId, requestStageEmails.stage],
        set: { sentAt: now },
        setWhere: lte(requestStageEmails.sentAt, now - windowMs),
      })
      .returning({ requestId: requestStageEmails.requestId })
      .all()
    return claimed.length > 0
  }

  async unsubscribeContact(requestId: string, email: string, now: number) {
    const updated = await this.database
      .update(requests)
      .set({ contactUnsubscribedAt: sql`coalesce(${requests.contactUnsubscribedAt}, ${now})` })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, requestId), eq(requests.contactEmail, email)))
      .returning({ id: requests.id })
      .all()
    return updated.length > 0
  }

  async setRequestCharge(id: string, charged: PrintCharge | null) {
    await this.database
      .update(requests)
      .set({ chargedAmount: charged?.amount ?? null, chargedCurrency: charged?.currency ?? null })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, id)))
      .run()
  }

  async listInventory<Kind extends InventoryKind>(kind: Kind) {
    return await this.inventoryWith(this.database, kind)
  }

  async changeInventory<Kind extends InventoryKind>(kind: Kind, change: (items: InventoryItems[Kind][]) => InventoryItems[Kind][]) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      return await this.writeInventory(tx, workspaceId, kind, change)
    })
  }

  async changeStores(change: (stores: Store[], consumables: Consumable[]) => { stores: Store[]; consumables: Consumable[] }) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const library = await this.inventoryWith(tx, 'consumables')
      let next: Consumable[] = library
      const stores = await this.writeInventory(tx, workspaceId, 'stores', (current) => {
        const changed = change(current, library)
        next = changed.consumables
        return changed.stores
      })
      return { ...stores, consumables: (await this.writeInventory(tx, workspaceId, 'consumables', () => next)).items }
    })
  }

  /** Stores what `change` makes of the items of `kind`, inside a transaction holding the workspace lock. */
  private async writeInventory<Kind extends InventoryKind>(
    tx: DatabaseTransaction,
    workspaceId: string,
    kind: Kind,
    change: (items: InventoryItems[Kind][]) => InventoryItems[Kind][],
  ) {
    const table = inventoryTables[kind] as InventoryTable
    const rows = await this.inventoryRows(tx, kind)
    const previous = rows.map((row) => inventoryItem(kind, row))
    const items = change(previous)
    const ids = new Set(items.map(({ id }) => id))
    if (ids.size !== items.length || previous.some(({ id }) => !ids.has(id)))
      throw new Error('inventory items are archived, never removed or repeated')
    const stored = new Map(rows.map((row, index) => [row.id, { row, item: previous[index] }]))
    let position = Math.max(-1, ...rows.map((row) => row.position))
    const now = Date.now()
    for (const item of items) {
      const before = stored.get(item.id)
      const columns = inventoryColumns(kind, item)
      if (
        before &&
        Boolean(before.item.archived) === Boolean(item.archived) &&
        isDeepStrictEqual(inventoryColumns(kind, before.item), columns)
      )
        continue
      const archivedAt = item.archived ? (before?.row.archivedAt ?? now) : null
      if (!before)
        await tx
          .insert(table)
          .values({ ...columns, workspaceId, id: item.id, position: ++position, archivedAt, createdAt: now, updatedAt: now } as never)
          .run()
      else
        await tx
          .update(table)
          .set({ ...columns, archivedAt, updatedAt: now })
          .where(and(eq(table.workspaceId, workspaceId), eq(table.id, item.id)))
          .run()
    }
    return { previous, items: (await this.inventoryRows(tx, kind)).map((row) => inventoryItem(kind, row)) }
  }

  async inventoryReferences(kind: InventoryKind, id: string) {
    return await this.inventoryReferencesWith(this.database, await this.workspace(), kind, id)
  }

  /**
   * Deletes one item once `check` accepts it (it may throw a `Response`), with everything naming it unlinked in the same
   * transaction under the workspace lock: usage keeps the item's name and kind where it was what the event used
   * (`keepsDeletedName`), prints and plates lose their printer but keep its print type, prints made in a deleted material
   * name none and so use the first active one of their print type, and equipment stops using a
   * deleted supply, and what a deleted store sold becomes `leaveStore` of itself with no store. Wear parts bound to a
   * deleted printer keep their `printer_id`, which has no foreign key.
   */
  async deleteInventoryItem<Kind extends InventoryKind>(
    kind: Kind,
    id: string,
    check: (item: InventoryItems[Kind] | undefined, references: InventoryReferences) => void,
    leaveStore: (consumable: Consumable, store: Store) => Consumable = (consumable) => consumable,
  ) {
    const workspaceId = await this.workspace()
    const table = inventoryTables[kind] as InventoryTable
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const row = await tx
        .select()
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, id)))
        .get()
      const item = row && inventoryItem(kind, row as (typeof inventoryTables)[Kind]['$inferSelect'])
      const references = await this.inventoryReferencesWith(tx, workspaceId, kind, id)
      check(item, references)
      if (!item) throw new Error('a deleted inventory item must exist')

      if (kind !== 'stores' && kind !== 'quotingPresets') await this.unlinkUsage(tx, workspaceId, kind, item)
      if (kind === 'printers') {
        const { printType } = item as PrinterProfile
        const assigned = and(eq(requests.workspaceId, workspaceId), eq(requests.printerId, id))
        const unassigned = await tx.select({ id: requests.id }).from(requests).where(assigned).all()
        await tx
          .update(requests)
          .set({ printerId: null, printType: sql`coalesce(${requests.printType}, ${printType})` })
          .where(assigned)
          .run()
        for (const request of unassigned) await this.recordRequestEvent(tx, 'request.updated', request.id)
        await tx
          .update(plates)
          .set({ printerId: null })
          .where(and(eq(plates.workspaceId, workspaceId), eq(plates.printerId, id)))
          .run()
        await tx
          .update(printJobs)
          .set({ printerId: null })
          .where(and(eq(printJobs.workspaceId, workspaceId), eq(printJobs.printerId, id)))
          .run()
        const now = Date.now()
        await tx
          .update(quotingPresets)
          .set({ printerId: null, archivedAt: sql`coalesce(${quotingPresets.archivedAt}, ${now})`, updatedAt: now })
          .where(and(eq(quotingPresets.workspaceId, workspaceId), eq(quotingPresets.printerId, id)))
          .run()
      }
      if (kind === 'quotingPresets') {
        await tx
          .delete(estimateJobs)
          .where(and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.presetId, id)))
          .run()
        await tx
          .delete(guestEstimates)
          .where(and(eq(guestEstimates.workspaceId, workspaceId), eq(guestEstimates.presetId, id)))
          .run()
      }
      if (kind === 'consumables') {
        await tx
          .update(requests)
          .set({ materialId: null })
          .where(and(eq(requests.workspaceId, workspaceId), eq(requests.materialId, id)))
          .run()
        const now = Date.now()
        await tx
          .update(storeProductLinks)
          .set({ consumableId: null, updatedAt: now })
          .where(and(eq(storeProductLinks.workspaceId, workspaceId), eq(storeProductLinks.consumableId, id)))
          .run()
        for (const equipmentItem of await this.inventoryWith(tx, 'equipment')) {
          if (!equipmentItem.supplies.some(({ consumableId }) => consumableId === id)) continue
          await tx
            .update(equipment)
            .set({ suppliesJson: JSON.stringify(withoutSupply(equipmentItem, id).supplies), updatedAt: now })
            .where(and(eq(equipment.workspaceId, workspaceId), eq(equipment.id, equipmentItem.id)))
            .run()
        }
      }
      if (kind === 'stores')
        await this.writeInventory(tx, workspaceId, 'consumables', (library) =>
          library.map((consumable) =>
            consumable.storeId === id ? { ...leaveStore(consumable, item as Store), storeId: undefined } : consumable,
          ),
        )

      await tx
        .delete(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, id)))
        .run()
      return { item, references, items: await this.inventoryWith(tx, kind) }
    })
  }

  async claimEstimateJob(
    choose: (
      candidates: EstimateCandidate[],
      presets: QuotingPreset[],
      printers: PrinterProfile[],
    ) => { claim?: EstimateClaim; abandoned: string[] },
    claim: { id: string; claimedAt: number; leaseExpiresAt: number },
  ) {
    const workspaceId = await this.workspace()
    // An idle worker asks every few seconds, so a scan that finds nothing to write takes no lock: the lock is a write.
    const unlocked = await this.scanEstimateCandidates(this.database, workspaceId, choose)
    if (!unlocked.claim && !unlocked.abandoned.length) return { abandoned: 0 }
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const chosen = await this.scanEstimateCandidates(tx, workspaceId, choose)
      for (const batch of chunks(chosen.abandoned, ABANDONED_CLAIMS_PER_STATEMENT))
        await tx
          .update(estimateJobs)
          .set({ status: 'failed', failureCode: 'abandoned', completedAt: claim.claimedAt })
          .where(and(eq(estimateJobs.workspaceId, workspaceId), inArray(estimateJobs.id, batch), eq(estimateJobs.status, 'claimed')))
          .run()
      if (!chosen.claim) return { abandoned: chosen.abandoned.length }
      const { requestId, presetId, presetDigest, modelPath, modelRevision, attempts } = chosen.claim
      await tx
        .delete(estimateJobs)
        .where(and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.requestId, requestId)))
        .run()
      // The claim records the revision it read with `modelPath`: a later model raises the request's revision, which makes
      // this claim stale.
      const [row] = await tx
        .insert(estimateJobs)
        .values({ workspaceId, requestId, presetId, presetDigest, modelPath, modelRevision, status: 'claimed', attempts, ...claim })
        .returning()
      return {
        job: estimateJob(row),
        preset: chosen.presets.find(({ id }) => id === presetId),
        abandoned: chosen.abandoned.length,
      }
    })
  }

  /**
   * Pages through the open requests, newest first, until `choose` picks one, so requests with nothing to do never keep
   * older ones from their turn. The claims it gives up on the way are gathered from every page it read.
   */
  private async scanEstimateCandidates(
    database: DatabaseExecutor,
    workspaceId: string,
    choose: (
      candidates: EstimateCandidate[],
      presets: QuotingPreset[],
      printers: PrinterProfile[],
    ) => { claim?: EstimateClaim; abandoned: string[] },
  ) {
    const presets = await this.inventoryWith(database, 'quotingPresets')
    const chosen: { claim?: EstimateClaim; abandoned: string[]; presets: QuotingPreset[] } = { abandoned: [], presets }
    if (!activeItems(presets).length) return chosen
    const printerProfiles = await this.inventoryWith(database, 'printers')
    let after: { createdAt: number; id: string } | undefined
    for (;;) {
      const rows = await database
        .select({ ...estimateRequestColumns, createdAt: requests.createdAt, job: estimateJobs })
        .from(requests)
        .leftJoin(estimateJobs, and(eq(estimateJobs.workspaceId, requests.workspaceId), eq(estimateJobs.requestId, requests.id)))
        .where(
          and(
            eq(requests.workspaceId, workspaceId),
            isNull(requests.archivedAt),
            isNotNull(requests.filePath),
            after && or(lt(requests.createdAt, after.createdAt), and(eq(requests.createdAt, after.createdAt), lt(requests.id, after.id))),
          ),
        )
        .orderBy(desc(requests.createdAt), desc(requests.id))
        .limit(ESTIMATE_CANDIDATE_LIMIT)
        .all()
      const candidates: EstimateCandidate[] = rows.map((row) => ({
        requestId: row.requestId,
        ...estimateRequest(row),
        ...(row.job && { job: estimateJob(row.job) }),
      }))
      const page = choose(candidates, presets, printerProfiles)
      chosen.abandoned.push(...page.abandoned)
      chosen.claim = page.claim
      const last = rows.at(-1)
      if (page.claim || !last || rows.length < ESTIMATE_CANDIDATE_LIMIT) return chosen
      after = { createdAt: last.createdAt, id: last.requestId }
    }
  }

  async estimateJob(id: string) {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select()
      .from(estimateJobs)
      .where(and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.id, id)))
      .get()
    if (!row) return undefined
    const job = estimateJob(row)
    return { job, current: await this.estimateJobState(this.database, workspaceId, job) }
  }

  async finishEstimateJob(id: string, finish: (job: EstimateJob | undefined, current: EstimateJobState) => EstimateOutcome) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const named = and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.id, id))
      const row = await tx.select().from(estimateJobs).where(named).get()
      const job = row && estimateJob(row)
      const outcome = finish(job, job ? await this.estimateJobState(tx, workspaceId, job) : { presets: [], printers: [] })
      if (!job) return undefined
      // A replacement that commits between the check and here deletes the claim, on PostgreSQL where writers interleave.
      const [stored]: (typeof estimateJobs.$inferSelect | undefined)[] = await tx
        .update(estimateJobs)
        .set(
          outcome.status === 'done'
            ? {
                status: 'done',
                seconds: outcome.seconds,
                grams: outcome.grams,
                engineVersion: outcome.engineVersion,
                completedAt: outcome.completedAt,
              }
            : {
                status: 'failed',
                failureCode: outcome.failureCode,
                failureDetail: outcome.failureDetail ?? null,
                engineVersion: outcome.engineVersion ?? null,
                completedAt: outcome.completedAt,
              },
        )
        .where(named)
        .returning()
      return stored && estimateJob(stored)
    })
  }

  /** The estimate rows of the named requests, read in batches well under either dialect's limit on bound parameters. */
  async estimateJobsFor(requestIds: string[]) {
    const workspaceId = await this.workspace()
    const unique = [...new Set(requestIds)]
    const jobs: EstimateJob[] = []
    for (let start = 0; start < unique.length; start += ESTIMATE_JOBS_PER_READ) {
      const rows = await this.database
        .select()
        .from(estimateJobs)
        .where(
          and(
            eq(estimateJobs.workspaceId, workspaceId),
            inArray(estimateJobs.requestId, unique.slice(start, start + ESTIMATE_JOBS_PER_READ)),
          ),
        )
        .all()
      jobs.push(...rows.map(estimateJob))
    }
    return jobs
  }

  async requestEstimate(id: string) {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select({ ...estimateRequestColumns, archivedAt: requests.archivedAt, job: estimateJobs })
      .from(requests)
      .leftJoin(estimateJobs, and(eq(estimateJobs.workspaceId, requests.workspaceId), eq(estimateJobs.requestId, requests.id)))
      .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, id)))
      .get()
    if (!row) return undefined
    return {
      request: { ...estimateRequest(row), archived: row.archivedAt !== null },
      ...(row.job && { job: estimateJob(row.job) }),
    }
  }

  /** How many estimate rows each preset digest has, by status and failure, leaving out rows of no known model revision. */
  async estimateJobCounts(): Promise<EstimateJobCount[]> {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        presetId: estimateJobs.presetId,
        presetDigest: estimateJobs.presetDigest,
        status: estimateJobs.status,
        failureCode: estimateJobs.failureCode,
        count: count(),
      })
      .from(estimateJobs)
      .where(and(eq(estimateJobs.workspaceId, workspaceId), ne(estimateJobs.modelRevision, -1)))
      .groupBy(estimateJobs.presetId, estimateJobs.presetDigest, estimateJobs.status, estimateJobs.failureCode)
      .all()
    return rows.map(({ failureCode, ...row }) => ({ ...row, ...(failureCode !== null && { failureCode }) }))
  }

  async requestGuestEstimate({ uploadId, presetId, presetDigest, requestedAt }: Parameters<Repository['requestGuestEstimate']>[0]) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const held = await tx
        .select({ id: guestUploads.id })
        .from(guestUploads)
        .where(and(eq(guestUploads.workspaceId, workspaceId), eq(guestUploads.id, uploadId), gt(guestUploads.expiresAt, requestedAt)))
        .get()
      if (!held) return false
      await tx
        .insert(guestEstimates)
        .values({ workspaceId, uploadId, presetId, presetDigest, status: 'waiting', attempts: 0, requestedAt })
        .onConflictDoNothing()
        .run()
      return true
    })
  }

  async guestEstimate(uploadId: string) {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select()
      .from(guestEstimates)
      .where(and(eq(guestEstimates.workspaceId, workspaceId), eq(guestEstimates.uploadId, uploadId)))
      .get()
    return row && guestEstimate(row)
  }

  async claimGuestEstimate(
    choose: Parameters<Repository['claimGuestEstimate']>[0],
    claim: Parameters<Repository['claimGuestEstimate']>[1],
  ) {
    const workspaceId = await this.workspace()
    // An idle worker asks every few seconds, so a scan that finds nothing to claim takes no lock: the lock is a write.
    if (!(await this.scanGuestEstimates(this.database, workspaceId, choose, claim))) return undefined
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const chosen = await this.scanGuestEstimates(tx, workspaceId, choose, claim)
      if (!chosen) return undefined
      const [row] = await tx
        .update(guestEstimates)
        .set({
          status: 'claimed',
          claimId: claim.id,
          claimedAt: claim.claimedAt,
          leaseExpiresAt: chosen.leaseExpiresAt,
          attempts: sql`${guestEstimates.attempts} + 1`,
        })
        .where(and(eq(guestEstimates.workspaceId, workspaceId), eq(guestEstimates.uploadId, chosen.uploadId)))
        .returning()
      return row && chosen.preset ? { estimate: guestEstimate(row), fileName: chosen.fileName, preset: chosen.preset } : undefined
    })
  }

  /** The guest estimate `choose` picks among those still waited on, of uploads still held, with its upload's file name. */
  private async scanGuestEstimates(
    database: DatabaseExecutor,
    workspaceId: string,
    choose: Parameters<Repository['claimGuestEstimate']>[0],
    { claimedAt, requestedSince }: { claimedAt: number; requestedSince: number },
  ) {
    const rows = await database
      .select({ estimate: guestEstimates, fileName: guestUploads.fileName })
      .from(guestEstimates)
      .innerJoin(guestUploads, and(eq(guestUploads.workspaceId, guestEstimates.workspaceId), eq(guestUploads.id, guestEstimates.uploadId)))
      .where(
        and(
          eq(guestEstimates.workspaceId, workspaceId),
          inArray(guestEstimates.status, ['waiting', 'claimed']),
          gt(guestEstimates.requestedAt, requestedSince),
          gt(guestUploads.expiresAt, claimedAt),
        ),
      )
      .all()
    if (!rows.length) return undefined
    const presets = await this.inventoryWith(database, 'quotingPresets')
    const picked = choose(
      rows.map((row) => guestEstimate(row.estimate)),
      presets,
    )
    const row = picked && rows.find(({ estimate }) => estimate.uploadId === picked.uploadId)
    if (!picked || !row) return undefined
    return { ...picked, fileName: row.fileName, preset: presets.find(({ id }) => id === row.estimate.presetId) }
  }

  async guestEstimateClaim(claimId: string, now: number) {
    const workspaceId = await this.workspace()
    return await this.guestEstimateHeld(this.database, workspaceId, claimId, now)
  }

  async finishGuestEstimate(claimId: string, now: number, finish: Parameters<Repository['finishGuestEstimate']>[2]) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const held = await this.guestEstimateHeld(tx, workspaceId, claimId, now)
      const outcome = finish(held?.estimate, {
        ...(held?.fileName !== undefined && { fileName: held.fileName }),
        presets: held?.presets ?? [],
      })
      if (!held) return undefined
      const [stored] = await tx
        .update(guestEstimates)
        .set(
          outcome.status === 'done'
            ? {
                status: 'done',
                seconds: outcome.seconds,
                grams: outcome.grams,
                engineVersion: outcome.engineVersion,
                completedAt: outcome.completedAt,
              }
            : {
                status: 'failed',
                failureCode: outcome.failureCode,
                failureDetail: outcome.failureDetail ?? null,
                engineVersion: outcome.engineVersion ?? null,
                completedAt: outcome.completedAt,
              },
        )
        .where(and(eq(guestEstimates.workspaceId, workspaceId), eq(guestEstimates.claimId, claimId)))
        .returning()
      return stored && guestEstimate(stored)
    })
  }

  /** The guest estimate a claim holds, its upload's file name while the upload is held, and the quoting presets. */
  private async guestEstimateHeld(database: DatabaseExecutor, workspaceId: string, claimId: string, now: number) {
    const row = await database
      .select({ estimate: guestEstimates, fileName: guestUploads.fileName })
      .from(guestEstimates)
      .leftJoin(
        guestUploads,
        and(
          eq(guestUploads.workspaceId, guestEstimates.workspaceId),
          eq(guestUploads.id, guestEstimates.uploadId),
          gt(guestUploads.expiresAt, now),
        ),
      )
      .where(and(eq(guestEstimates.workspaceId, workspaceId), eq(guestEstimates.claimId, claimId)))
      .get()
    if (!row) return undefined
    return {
      estimate: guestEstimate(row.estimate),
      ...(row.fileName !== null && { fileName: row.fileName }),
      presets: await this.inventoryWith(database, 'quotingPresets'),
    }
  }

  /** A claimed request as it stands, with what a new claim would weigh it against. */
  private async estimateJobState(database: DatabaseExecutor, workspaceId: string, job: EstimateJob): Promise<EstimateJobState> {
    const request = await database
      .select(estimateRequestColumns)
      .from(requests)
      .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, job.requestId), isNull(requests.archivedAt)))
      .get()
    return {
      ...(request && { request: estimateRequest(request) }),
      presets: await this.inventoryWith(database, 'quotingPresets'),
      printers: await this.inventoryWith(database, 'printers'),
    }
  }

  /** Usage that named a deleted item keeps its name and kind where the item was what it used, and loses the link. */
  private async unlinkUsage(tx: DatabaseTransaction, workspaceId: string, kind: UsageInventoryKind, item: InventoryItems[InventoryKind]) {
    const id = item.id
    const field = usageInventoryFields[kind]
    const named = and(eq(usageEvents.workspaceId, workspaceId), eq(usageEvents[field], id))
    const events = await tx
      .select({
        id: usageEvents.id,
        consumableId: usageEvents.consumableId,
        equipmentId: usageEvents.equipmentId,
        deletedItemName: usageEvents.deletedItemName,
      })
      .from(usageEvents)
      .where(named)
      .all()
    const keeping = events
      .filter((event) =>
        keepsDeletedName(
          {
            consumableId: event.consumableId ?? undefined,
            equipmentId: event.equipmentId ?? undefined,
            deletedItemName: event.deletedItemName ?? undefined,
          },
          kind,
        ),
      )
      .map((event) => event.id)
    for (let start = 0; start < keeping.length; start += USAGE_INSERT_BATCH)
      await tx
        .update(usageEvents)
        .set({ deletedItemName: item.name, deletedItemKind: deletedItemKind(kind, item) })
        .where(and(eq(usageEvents.workspaceId, workspaceId), inArray(usageEvents.id, keeping.slice(start, start + USAGE_INSERT_BATCH))))
        .run()
    await tx
      .update(usageEvents)
      .set({ [field]: null })
      .where(named)
      .run()
  }

  private async inventoryReferencesWith(
    database: DatabaseExecutor,
    workspaceId: string,
    kind: InventoryKind,
    id: string,
  ): Promise<InventoryReferences> {
    if (kind === 'stores') {
      const bought = await database
        .select({ count: count() })
        .from(consumables)
        .where(and(eq(consumables.workspaceId, workspaceId), eq(consumables.storeId, id)))
        .get()
      return { ...NO_REFERENCES, bought: bought?.count ?? 0 }
    }
    if (kind === 'quotingPresets') {
      const estimates = await database
        .select({ count: count() })
        .from(estimateJobs)
        .where(and(eq(estimateJobs.workspaceId, workspaceId), eq(estimateJobs.presetId, id)))
        .get()
      return { ...NO_REFERENCES, estimates: estimates?.count ?? 0 }
    }
    const usage = await database
      .select({ stage: usageEvents.stage, count: count() })
      .from(usageEvents)
      .where(and(eq(usageEvents.workspaceId, workspaceId), eq(usageEvents[usageInventoryFields[kind]], id)))
      .groupBy(usageEvents.stage)
      .all()
    const events = (stock: boolean) =>
      usage.filter(({ stage }) => (stage === 'stock') === stock).reduce((total, row) => total + row.count, 0)
    const references = { ...NO_REFERENCES, usage: events(false), stock: events(true) }
    if (kind === 'consumables') {
      const supplied = (await this.inventoryWith(database, 'equipment')).filter((item) =>
        item.supplies.some(({ consumableId }) => consumableId === id),
      )
      const linked = await database
        .select({ count: count() })
        .from(storeProductLinks)
        .where(and(eq(storeProductLinks.workspaceId, workspaceId), eq(storeProductLinks.consumableId, id)))
        .get()
      const madeIn = await database
        .select({ count: count() })
        .from(requests)
        .where(and(eq(requests.workspaceId, workspaceId), eq(requests.materialId, id)))
        .get()
      return { ...references, supplies: supplied.length, materials: madeIn?.count ?? 0, storeProducts: linked?.count ?? 0 }
    }
    if (kind !== 'printers') return references
    const [assigned, plated, parts, presets] = await Promise.all([
      database
        .select({ count: count() })
        .from(requests)
        .where(and(eq(requests.workspaceId, workspaceId), eq(requests.printerId, id)))
        .get(),
      database
        .select({ count: count() })
        .from(plates)
        .where(and(eq(plates.workspaceId, workspaceId), eq(plates.printerId, id)))
        .get(),
      database
        .select({ count: count() })
        .from(consumables)
        .where(and(eq(consumables.workspaceId, workspaceId), eq(consumables.kind, 'part'), eq(consumables.printerId, id)))
        .get(),
      database
        .select({ count: count() })
        .from(quotingPresets)
        .where(and(eq(quotingPresets.workspaceId, workspaceId), eq(quotingPresets.printerId, id)))
        .get(),
    ])
    return {
      ...references,
      requests: assigned?.count ?? 0,
      plates: plated?.count ?? 0,
      parts: parts?.count ?? 0,
      quotingPresets: presets?.count ?? 0,
    }
  }

  private async inventoryWith<Kind extends InventoryKind>(database: DatabaseExecutor, kind: Kind) {
    return (await this.inventoryRows(database, kind)).map((row) => inventoryItem(kind, row))
  }

  private async inventoryRows<Kind extends InventoryKind>(database: DatabaseExecutor, kind: Kind) {
    const table = inventoryTables[kind] as InventoryTable
    return (await database
      .select()
      .from(table)
      .where(eq(table.workspaceId, await this.workspace()))
      .orderBy(asc(table.position), asc(table.id))
      .all()) as (typeof inventoryTables)[Kind]['$inferSelect'][]
  }

  /** Names stored before the length limit existed would otherwise be impossible to confirm when deleting the workspace. */
  private async shortenLongWorkspaceNames() {
    if (this.workspaceId) return
    const workspaces = await this.database.select({ id: organization.id, name: organization.name }).from(organization).all()
    for (const workspace of workspaces) {
      if (workspace.name.length <= MAX_WORKSPACE_NAME_LENGTH) continue
      await this.database
        .update(organization)
        .set({ name: truncateWorkspaceName(workspace.name) })
        .where(eq(organization.id, workspace.id))
        .run()
    }
  }

  private async backfillAutomaticPrinterAssignments(requestIds?: string[]) {
    const workspaceIds = this.workspaceId
      ? [this.workspaceId]
      : (await this.database.select({ id: organization.id }).from(organization).orderBy(organization.createdAt).all()).map(({ id }) => id)

    for (const workspaceId of workspaceIds) {
      const repository = this.workspaceId === workspaceId ? this : await this.scoped(workspaceId)
      const profiles = await repository.listInventory('printers')
      if (!profiles.length) continue
      if (normalizeBoardConfig(await repository.getSetting<Partial<BoardConfig>>('board')).manualPrinterAssignment) continue
      const existingRequests = await repository.listRequests()
      const automatic = existingRequests
        .filter(
          (request) =>
            (!requestIds || requestIds.includes(request.id)) &&
            // A print already made stays on the printer it was made on, so its recorded and estimated usage keeps meaning.
            !request.archivedAt &&
            outstandingCopies(request) > 0 &&
            !profiles.find((profile) => profile.id === request.printerId)?.archived &&
            (request.automaticPrinterAssignment || request.requestedPrintType),
        )
        .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))

      for (const request of automatic) {
        const printType = request.printerId
          ? profiles.find((profile) => profile.id === request.printerId)?.printType
          : request.requestedPrintType
        if (!printType) continue
        const printer = automaticallyAssignedPrinter(profiles, existingRequests, printType, request.id, request.modelDimensions)
        const printerId = printer?.id
        const requestedPrintType = printer ? undefined : printType
        if (request.printerId !== printerId || request.requestedPrintType !== requestedPrintType || !request.automaticPrinterAssignment) {
          await repository.updateRequest(request.id, {
            printerId: printerId ?? null,
            requestedPrintType: requestedPrintType ?? null,
            automaticPrinterAssignment: true,
          })
        }
        request.printerId = printerId
        request.requestedPrintType = requestedPrintType
        request.automaticPrinterAssignment = true
      }
    }
  }

  async countUsers() {
    return (await this.database.select({ count: count() }).from(user).get())?.count ?? 0
  }

  async setUserLocale(userId: string, locale: Locale | undefined) {
    await this.database
      .update(user)
      .set({ locale: locale ?? null })
      .where(eq(user.id, userId))
      .run()
  }

  async userLocale(userId: string) {
    const locale = (await this.database.select({ locale: user.locale }).from(user).where(eq(user.id, userId)).get())?.locale
    return isLocale(locale) ? locale : undefined
  }

  async getUserOnboarding(userId: string, workspaceId?: string): Promise<OnboardingProgress> {
    const [userProgress, workspaceProgress] = await Promise.all([
      this.database.select().from(userOnboarding).where(eq(userOnboarding.userId, userId)).get(),
      workspaceId
        ? this.database
            .select()
            .from(workspaceOnboarding)
            .where(and(eq(workspaceOnboarding.workspaceId, workspaceId), eq(workspaceOnboarding.userId, userId)))
            .get()
        : undefined,
    ])
    return {
      completedTasks: [
        ...onboardingTasksForScope(parseOnboardingTasks(userProgress?.completedTasks ?? '[]'), 'user'),
        ...onboardingTasksForScope(parseOnboardingTasks(workspaceProgress?.completedTasks ?? '[]'), 'workspace'),
      ],
      skippedTasks: [
        ...onboardingTasksForScope(parseOnboardingTasks(userProgress?.skippedTasks ?? '[]'), 'user'),
        ...onboardingTasksForScope(parseOnboardingTasks(workspaceProgress?.skippedTasks ?? '[]'), 'workspace'),
      ],
      celebratedTasks: [
        ...onboardingTasksForScope(parseOnboardingTasks(userProgress?.celebratedTasks ?? '[]'), 'user'),
        ...onboardingTasksForScope(parseOnboardingTasks(workspaceProgress?.celebratedTasks ?? '[]'), 'workspace'),
      ],
    }
  }

  async saveUserOnboarding(userId: string, progress: OnboardingProgress, workspaceId?: string) {
    const userValues = {
      userId,
      completedTasks: JSON.stringify(onboardingTasksForScope(progress.completedTasks, 'user')),
      skippedTasks: JSON.stringify(onboardingTasksForScope(progress.skippedTasks, 'user')),
      celebratedTasks: JSON.stringify(onboardingTasksForScope(progress.celebratedTasks, 'user')),
      updatedAt: Date.now(),
    }
    await this.database.transaction(async (transaction) => {
      await transaction
        .insert(userOnboarding)
        .values(userValues)
        .onConflictDoUpdate({ target: userOnboarding.userId, set: userValues })
        .run()
      if (!workspaceId) return
      const workspaceValues = {
        workspaceId,
        userId,
        completedTasks: JSON.stringify(onboardingTasksForScope(progress.completedTasks, 'workspace')),
        skippedTasks: JSON.stringify(onboardingTasksForScope(progress.skippedTasks, 'workspace')),
        celebratedTasks: JSON.stringify(onboardingTasksForScope(progress.celebratedTasks, 'workspace')),
        updatedAt: Date.now(),
      }
      await transaction
        .insert(workspaceOnboarding)
        .values(workspaceValues)
        .onConflictDoUpdate({ target: [workspaceOnboarding.workspaceId, workspaceOnboarding.userId], set: workspaceValues })
        .run()
    })
  }

  async notificationPreferences(userId: string) {
    const workspaceId = await this.workspace()
    const membership = await this.database
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, workspaceId), eq(member.userId, userId)))
      .get()
    if (!membership) return undefined
    const stored = await this.database
      .select({ kind: memberNotificationPreferences.kind, enabled: memberNotificationPreferences.enabled })
      .from(memberNotificationPreferences)
      .where(and(eq(memberNotificationPreferences.workspaceId, workspaceId), eq(memberNotificationPreferences.userId, userId)))
      .all()
    return notificationPreferences(stored)
  }

  async setNotificationPreference(userId: string, kind: NotificationKind, enabled: boolean) {
    const values = { workspaceId: await this.workspace(), userId, kind, enabled, updatedAt: Date.now() }
    await this.database
      .insert(memberNotificationPreferences)
      .values(values)
      .onConflictDoUpdate({
        target: [memberNotificationPreferences.workspaceId, memberNotificationPreferences.userId, memberNotificationPreferences.kind],
        set: { enabled, updatedAt: values.updatedAt },
      })
      .run()
  }

  async registerPushDevice(device: { token: string; userId: string; sessionId: string }, now: number) {
    const { userId, sessionId } = device
    await this.database.transaction(async (transaction) => {
      // Serializes one account's registrations so two at once cannot both stay under the cap.
      await this.lockUserRow(transaction, userId)
      await transaction
        .insert(pushDevice)
        .values({ ...device, lastSeenAt: now })
        .onConflictDoUpdate({ target: pushDevice.token, set: { userId, sessionId, lastSeenAt: now } })
        .run()
      const devices = await transaction
        .select({ token: pushDevice.token })
        .from(pushDevice)
        .where(eq(pushDevice.userId, userId))
        .orderBy(desc(pushDevice.lastSeenAt), desc(pushDevice.token))
        .all()
      const forgotten = devices.slice(PUSH_DEVICES_PER_USER).map(({ token }) => token)
      if (forgotten.length > 0) {
        await transaction
          .delete(pushDevice)
          .where(and(eq(pushDevice.userId, userId), inArray(pushDevice.token, forgotten)))
          .run()
      }
    })
  }

  async unregisterPushDevice(userId: string, token: string) {
    await this.database
      .delete(pushDevice)
      .where(and(eq(pushDevice.token, token), eq(pushDevice.userId, userId)))
      .run()
  }

  async forgetPushTokens(tokens: string[]) {
    if (tokens.length === 0) return
    await this.database.delete(pushDevice).where(inArray(pushDevice.token, tokens)).run()
  }

  /** The account's devices whose session is still live: nothing deletes a session that lapses unused, so its device stays until then. */
  async pushTokens(userId: string) {
    const devices = await this.database
      .select({ token: pushDevice.token })
      .from(pushDevice)
      .innerJoin(authSession, eq(authSession.id, pushDevice.sessionId))
      .where(and(eq(pushDevice.userId, userId), gt(authSession.expiresAt, new Date())))
      .all()
    return devices.map(({ token }) => token)
  }

  async countOwnedWorkspaces(userId: string) {
    return await this.countOwnedWorkspacesWith(this.database, userId)
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceSummary[]> {
    return await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, userId))
      .orderBy(organization.name, organization.id)
      .all()
  }

  async listOwnedWorkspaces(userId: string): Promise<OwnedWorkspace[]> {
    const owned = this.database
      .select({ id: member.organizationId })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.role, 'owner')))
    return await this.database
      .select({
        id: organization.id,
        name: organization.name,
        ownerCount: sql<number>`SUM(CASE WHEN ${member.role} = 'owner' THEN 1 ELSE 0 END)`.mapWith(Number),
        memberCount: count(member.id),
      })
      .from(organization)
      .innerJoin(member, eq(member.organizationId, organization.id))
      .where(inArray(organization.id, owned))
      .groupBy(organization.id, organization.name)
      .orderBy(organization.name, organization.id)
      .all()
  }

  async hasBillableSubscription(userId: string) {
    return (await this.listBillableSubscriptions(userId)).length > 0
  }

  async otherAccountCounts(userId: string) {
    const row = await this.database
      .select({ accounts: count(), superAdmins: count(sql`CASE WHEN ${user.role} = 'super_admin' THEN 1 END`) })
      .from(user)
      .where(ne(user.id, userId))
      .get()
    return { accounts: row?.accounts ?? 0, superAdmins: row?.superAdmins ?? 0 }
  }

  async listBillableSubscriptions(userId: string) {
    return await this.database
      .select({ id: subscription.id, stripeSubscriptionId: subscription.stripeSubscriptionId })
      .from(subscription)
      .where(and(eq(subscription.referenceId, userId), inArray(subscription.status, BILLABLE_SUBSCRIPTION_STATUSES)))
      .orderBy(subscription.id)
      .all()
  }

  async markSubscriptionsCanceled(ids: string[], at: Date) {
    if (ids.length === 0) return
    await this.database
      .update(subscription)
      .set({ status: 'canceled', canceledAt: at, endedAt: at, updatedAt: at })
      .where(inArray(subscription.id, ids))
      .run()
  }

  async deleteWorkspaceRecord(workspaceId: string) {
    await this.database.delete(organization).where(eq(organization.id, workspaceId)).run()
  }

  async listWorkspaces() {
    return await this.database.select({ id: organization.id, name: organization.name, slug: organization.slug }).from(organization).all()
  }

  async workspaceById(id: string) {
    return await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, id))
      .get()
  }

  async workspaceForUser(userId: string, slug: string) {
    return await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.userId, userId), eq(organization.slug, slug)))
      .get()
  }

  /**
   * The API token with this hash, its workspace, and the member it acts as, with their current role; global, since the
   * token is all the request carries.
   */
  async apiTokenForHash(tokenHash: string) {
    return await this.database
      .select({
        id: apiTokens.id,
        scope: apiTokens.scope,
        lastUsedAt: apiTokens.lastUsedAt,
        workspace: { id: organization.id, name: organization.name, slug: organization.slug },
        role: member.role,
        user: { id: user.id, email: user.email, name: user.name },
      })
      .from(apiTokens)
      .innerJoin(organization, eq(organization.id, apiTokens.workspaceId))
      .innerJoin(member, and(eq(member.organizationId, apiTokens.workspaceId), eq(member.userId, apiTokens.createdBy)))
      .innerJoin(user, eq(user.id, apiTokens.createdBy))
      .where(eq(apiTokens.tokenHash, tokenHash))
      .get()
  }

  async recordApiTokenUse(workspaceId: string, id: string, now: number) {
    await this.database
      .update(apiTokens)
      .set({ lastUsedAt: now })
      .where(and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.id, id)))
      .run()
  }

  /** The workspace a Spoolman token sends to; global, since the token is all the request carries. */
  async workspaceForSpoolmanToken(tokenHash: string) {
    return await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(spoolmanConnections)
      .innerJoin(organization, eq(organization.id, spoolmanConnections.workspaceId))
      .where(eq(spoolmanConnections.tokenHash, tokenHash))
      .get()
  }

  /** The request a tracking link opens, with its workspace; global, since the token is all the link carries. */
  async requestForTrackingToken(token: string) {
    return await this.database
      .select({ requestId: requests.id, workspace: { id: organization.id, name: organization.name, slug: organization.slug } })
      .from(requests)
      .innerJoin(organization, eq(organization.id, requests.workspaceId))
      .where(eq(requests.trackingToken, token))
      .get()
  }

  /** The request a confirmation link's token hash opens, with its workspace; global, since the token is all the link carries. */
  async requestForConfirmationToken(tokenHash: string) {
    return await this.database
      .select({ requestId: requests.id, workspace: { id: organization.id, name: organization.name, slug: organization.slug } })
      .from(requests)
      .innerJoin(organization, eq(organization.id, requests.workspaceId))
      .where(eq(requests.confirmationTokenHash, tokenHash))
      .get()
  }

  async workspaceBySlug(slug: string) {
    return await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.slug, slug))
      .get()
  }

  async isPersonalWorkspace(userId: string, workspaceId: string) {
    return Boolean(
      await this.database
        .select({ id: organization.id })
        .from(organization)
        .where(and(eq(organization.id, workspaceId), eq(organization.personalOwnerId, userId)))
        .get(),
    )
  }

  async setPersonalWorkspace(userId: string, workspaceId: string) {
    await this.database.transaction(async (tx) => {
      const owned = await tx
        .select({ id: organization.id })
        .from(organization)
        .innerJoin(member, and(eq(member.organizationId, organization.id), eq(member.userId, userId), eq(member.role, 'owner')))
        .where(eq(organization.id, workspaceId))
        .get()
      if (!owned) throw new Response('workspace not found', { status: 404 })
      await tx.update(organization).set({ personalOwnerId: null }).where(eq(organization.personalOwnerId, userId)).run()
      await tx.update(organization).set({ personalOwnerId: userId }).where(eq(organization.id, workspaceId)).run()
    })
  }

  async addWorkspaceMember(userId: string, role: WorkspaceRole) {
    return await this.addWorkspaceMemberWith(this.database, await this.workspace(), userId, role)
  }

  async claimInviteGlobally(tokenHash: string, now: number, email: string) {
    const row = await this.database
      .update(invites)
      .set({ usedAt: now })
      .where(claimableInvite(tokenHash, now, email))
      .returning()
      .get()
    return row
      ? {
          id: row.id,
          workspaceId: row.workspaceId,
          role: row.role,
          label: row.label ?? undefined,
          recipientEmail: row.recipientEmail ?? undefined,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          usedAt: row.usedAt!,
        }
      : undefined
  }

  async inviteClaimableGlobally(tokenHash: string, now: number, email: string) {
    return (
      (await this.database
        .select({ id: invites.id })
        .from(invites)
        .where(claimableInvite(tokenHash, now, email))
        .get()) !== undefined
    )
  }

  async workspaceSlugForInvite(tokenHash: string, _now: number) {
    return (
      await this.database
        .select({ slug: organization.slug })
        .from(invites)
        .innerJoin(organization, eq(organization.id, invites.workspaceId))
        .where(eq(invites.tokenHash, tokenHash))
        .get()
    )?.slug
  }

  async completeInviteGlobally(id: string, userId: string) {
    const invite = await this.database.select().from(invites).where(eq(invites.id, id)).get()
    if (!invite) return
    await this.database.transaction(async (tx) => {
      await tx.update(invites).set({ usedBy: userId }).where(eq(invites.id, id)).run()
      await this.addWorkspaceMemberWith(tx, invite.workspaceId, userId, invite.role === 'admin' ? 'admin' : 'member')
    })
  }

  async ensurePersonalWorkspace(identity: { id: string; name: string }, t: Messages['common'] = messagesFor().common) {
    const existing = await this.database
      .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
      .from(organization)
      .innerJoin(member, and(eq(member.organizationId, organization.id), eq(member.userId, identity.id)))
      .where(eq(organization.personalOwnerId, identity.id))
      .get()
    if (existing) return existing
    if ((await this.listWorkspacesForUser(identity.id)).length > 0) return undefined
    if (process.env.NODE_ENV === 'test') {
      const testWorkspace = await this.workspaceBySlug('test-workspace')
      if (testWorkspace) {
        const scoped = await this.scoped(testWorkspace.id)
        await scoped.addWorkspaceMember(identity.id, 'owner')
        await this.database.update(organization).set({ personalOwnerId: identity.id }).where(eq(organization.id, testWorkspace.id)).run()
        return { ...testWorkspace, role: 'owner' as const }
      }
    }

    return await this.database.transaction(async (tx) => {
      const concurrent = await tx
        .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
        .from(organization)
        .innerJoin(member, and(eq(member.organizationId, organization.id), eq(member.userId, identity.id)))
        .where(eq(organization.personalOwnerId, identity.id))
        .get()
      if (concurrent) return concurrent
      const membership = await tx.select({ id: member.id }).from(member).where(eq(member.userId, identity.id)).get()
      if (membership) return undefined

      return await this.createOwnedWorkspace(tx, identity.id, personalWorkspaceName(identity.name, t), {
        personalOwnerId: identity.id,
        slugName: identity.name,
      })
    })
  }

  async createWorkspace(
    identity: { id: string },
    requestedName: string,
    initialSettings: Record<string, unknown> = {},
    maxOwnedWorkspaces?: number,
  ) {
    return await this.database.transaction(async (tx) => {
      if (maxOwnedWorkspaces !== undefined) {
        await this.lockUserRow(tx, identity.id)
        const owned = await this.countOwnedWorkspacesWith(tx, identity.id)
        if (owned >= maxOwnedWorkspaces)
          throw new Response(`hosted accounts can own up to ${maxOwnedWorkspaces} workspaces`, { status: 409 })
      }
      const name = requestedName.trim()
      return await this.createOwnedWorkspace(tx, identity.id, name, { initialSettings })
    })
  }

  private async createOwnedWorkspace(
    database: DatabaseExecutor,
    userId: string,
    name: string,
    options: { personalOwnerId?: string; slugName?: string; initialSettings?: Record<string, unknown> } = {},
  ) {
    const id = crypto.randomUUID()
    const slug = await this.availableWorkspaceSlug(database, options.slugName ?? name)
    const createdAt = new Date()
    await database.insert(organization).values({ id, name, slug, personalOwnerId: options.personalOwnerId, createdAt }).run()
    await this.addWorkspaceMemberWith(database, id, userId, 'owner', createdAt)
    for (const [key, value] of Object.entries(options.initialSettings ?? {})) {
      await database
        .insert(settings)
        .values({ workspaceId: id, key, valueJson: JSON.stringify(value), updatedAt: Date.now() })
        .run()
    }
    return { id, name, slug, role: 'owner' as const }
  }

  private async addWorkspaceMemberWith(
    database: DatabaseExecutor,
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
    createdAt = new Date(),
  ) {
    const added = await database
      .insert(member)
      .values({ id: crypto.randomUUID(), organizationId: workspaceId, userId, role, createdAt })
      .onConflictDoNothing()
      .returning({ id: member.id })
      .get()
    return Boolean(added)
  }

  private async availableWorkspaceSlug(database: DatabaseExecutor, name: string) {
    const base = workspaceSlug(name)
    let slug = base
    for (
      let suffix = 2;
      await database.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug)).get();
      suffix++
    ) {
      slug = `${base}-${suffix}`
    }
    return slug
  }

  private async lockUserRow(database: DatabaseExecutor, userId: string) {
    await database
      .update(user)
      .set({ name: sql`${user.name}` })
      .where(eq(user.id, userId))
      .run()
  }

  private async countOwnedWorkspacesWith(database: DatabaseExecutor, userId: string) {
    return (
      (
        await database
          .select({ count: count() })
          .from(member)
          .where(and(eq(member.userId, userId), eq(member.role, 'owner')))
          .get()
      )?.count ?? 0
    )
  }

  async setWorkspaceMemberRole(userId: string, role: WorkspaceRole) {
    const current = await this.database
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, await this.workspace()), eq(member.userId, userId)))
      .get()
    if (!current) throw new Response('member not found', { status: 404 })
    if (current.role === 'owner') throw new Response('transfer workspace ownership before changing the owner role', { status: 409 })
    if (role === 'owner') throw new Response('ownership transfer is not supported here', { status: 400 })
    const workspaceId = await this.workspace()
    await this.database.transaction(async (tx) => {
      await tx
        .update(member)
        .set({ role })
        .where(and(eq(member.organizationId, workspaceId), eq(member.userId, userId)))
        .run()
      // A token acts as the admin who created it, so it goes with their admin role rather than waiting for it to return.
      if (role === 'member')
        await tx
          .delete(apiTokens)
          .where(and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.createdBy, userId)))
          .run()
    })
  }

  async removeWorkspaceMember(userId: string) {
    const current = await this.database
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, await this.workspace()), eq(member.userId, userId)))
      .get()
    if (!current) return false
    if (current.role === 'owner') throw new Response('the workspace owner cannot be removed', { status: 409 })
    await this.database
      .delete(member)
      .where(and(eq(member.organizationId, await this.workspace()), eq(member.userId, userId)))
      .run()
    return true
  }

  async createInvite(invite: { id: string; tokenHash: string; role: Role; label?: string; recipientEmail?: string; expiresAt: number }) {
    const workspaceId = await this.workspace()
    await this.database
      .insert(invites)
      .values({
        id: invite.id,
        workspaceId,
        tokenHash: invite.tokenHash,
        role: invite.role,
        label: invite.label,
        recipientEmail: invite.recipientEmail,
        createdAt: Date.now(),
        expiresAt: invite.expiresAt,
      })
      .run()
  }

  async listInvites() {
    const workspaceId = await this.workspace()
    return (
      await this.database.select().from(invites).where(eq(invites.workspaceId, workspaceId)).orderBy(desc(invites.createdAt)).all()
    ).map(mapInvite)
  }

  async findInvite(tokenHash: string) {
    const workspaceId = await this.workspace()
    const row = await this.database
      .select()
      .from(invites)
      .where(and(eq(invites.workspaceId, workspaceId), eq(invites.tokenHash, tokenHash)))
      .get()
    return row ? mapInvite(row) : undefined
  }

  async claimInvite(tokenHash: string, now: number) {
    const workspaceId = await this.workspace()
    const row = await this.database
      .update(invites)
      .set({ usedAt: now })
      .where(
        and(eq(invites.workspaceId, workspaceId), eq(invites.tokenHash, tokenHash), isNull(invites.usedAt), gt(invites.expiresAt, now)),
      )
      .returning()
      .get()
    return row ? mapInvite(row) : undefined
  }

  async completeInvite(id: string, userId: string) {
    await this.database
      .update(invites)
      .set({ usedBy: userId })
      .where(and(eq(invites.workspaceId, await this.workspace()), eq(invites.id, id)))
      .run()
  }

  async acceptInviteForUser(tokenHash: string, now: number, identity: { id: string; email: string }) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const invite = await tx
        .select()
        .from(invites)
        .where(
          and(eq(invites.workspaceId, workspaceId), eq(invites.tokenHash, tokenHash), isNull(invites.usedAt), gt(invites.expiresAt, now)),
        )
        .get()
      if (!invite) return undefined
      if (invite.recipientEmail && invite.recipientEmail !== normalizeEmail(identity.email)) {
        throw new Response('this invitation belongs to another account', { status: 403 })
      }
      await tx.update(invites).set({ usedAt: now, usedBy: identity.id }).where(eq(invites.id, invite.id)).run()
      await this.addWorkspaceMemberWith(tx, workspaceId, identity.id, invite.role === 'admin' ? 'admin' : 'member')
      return { ...mapInvite(invite), usedAt: now }
    })
  }

  async listApiTokens(): Promise<ApiToken[]> {
    const rows = await this.database
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        scope: apiTokens.scope,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
        createdById: apiTokens.createdBy,
        createdByName: user.name,
      })
      .from(apiTokens)
      .innerJoin(user, eq(user.id, apiTokens.createdBy))
      .where(eq(apiTokens.workspaceId, await this.workspace()))
      .orderBy(asc(apiTokens.createdAt), asc(apiTokens.id))
      .all()
    return rows.map(({ createdById, createdByName, lastUsedAt, ...token }) => ({
      ...token,
      createdBy: { id: createdById, name: createdByName },
      ...(lastUsedAt !== null && { lastUsedAt }),
    }))
  }

  async createApiToken(
    token: { id: string; name: string; scope: ApiTokenScope; tokenHash: string; createdBy: string },
    now: number,
    maxTokens: number,
  ) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const held = (await tx.select({ total: count() }).from(apiTokens).where(eq(apiTokens.workspaceId, workspaceId)).get())?.total ?? 0
      if (held >= maxTokens) return false
      await tx
        .insert(apiTokens)
        .values({ ...token, workspaceId, createdAt: now })
        .run()
      return true
    })
  }

  async revokeApiToken(id: string) {
    const removed = await this.database
      .delete(apiTokens)
      .where(and(eq(apiTokens.workspaceId, await this.workspace()), eq(apiTokens.id, id)))
      .returning({ id: apiTokens.id })
      .all()
    return removed.length > 0
  }

  async spoolmanConnection() {
    const row = await this.database
      .select({ createdAt: spoolmanConnections.createdAt, receivedAt: spoolmanConnections.receivedAt })
      .from(spoolmanConnections)
      .where(eq(spoolmanConnections.workspaceId, await this.workspace()))
      .get()
    return row && { createdAt: row.createdAt, ...(row.receivedAt !== null && { receivedAt: row.receivedAt }) }
  }

  async connectSpoolman(tokenHash: string, now: number) {
    const workspaceId = await this.workspace()
    await this.database
      .insert(spoolmanConnections)
      .values({ workspaceId, tokenHash, createdAt: now })
      // A replaced token has received nothing yet, so the page waits for its first send rather than showing the old one's.
      .onConflictDoUpdate({ target: spoolmanConnections.workspaceId, set: { tokenHash, createdAt: now, receivedAt: null } })
      .run()
  }

  async disconnectSpoolman() {
    await this.database
      .delete(spoolmanConnections)
      .where(eq(spoolmanConnections.workspaceId, await this.workspace()))
      .run()
  }

  async listSpoolmanSpools(): Promise<SpoolmanSpool[]> {
    const rows = await this.database
      .select()
      .from(spoolmanSpools)
      .where(eq(spoolmanSpools.workspaceId, await this.workspace()))
      .orderBy(spoolmanSpools.id)
      .all()
    return rows.map(
      ({ workspaceId: _workspace, filamentName, vendor, material, colourHex, externalId, remainingGrams, archived, ...spool }) => ({
        ...spool,
        archived,
        ...(filamentName !== null && { filamentName }),
        ...(vendor !== null && { vendor }),
        ...(material !== null && { material }),
        ...(colourHex !== null && { colourHex }),
        ...(externalId !== null && { externalId }),
        ...(remainingGrams !== null && { remainingGrams }),
      }),
    )
  }

  async receiveSpoolman(change: SpoolmanChange, now: number, maxSpools: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const connection = await tx
        .select({ receivedAt: spoolmanConnections.receivedAt })
        .from(spoolmanConnections)
        .where(eq(spoolmanConnections.workspaceId, workspaceId))
        .get()
      if (!connection) return { received: false as const }
      const row = (spool: Omit<SpoolmanSpool, 'updatedAt'>) => ({
        workspaceId,
        id: spool.id,
        filamentId: spool.filamentId,
        filamentName: spool.filamentName ?? null,
        vendor: spool.vendor ?? null,
        material: spool.material ?? null,
        colourHex: spool.colourHex ?? null,
        externalId: spool.externalId ?? null,
        remainingGrams: spool.remainingGrams ?? null,
        archived: spool.archived,
        updatedAt: now,
      })
      if ('replace' in change) {
        await tx.delete(spoolmanSpools).where(eq(spoolmanSpools.workspaceId, workspaceId)).run()
        // Batches stay well below SQLite's limit on bound parameters.
        for (let start = 0; start < change.replace.length; start += 500)
          await tx
            .insert(spoolmanSpools)
            .values(change.replace.slice(start, start + 500).map(row))
            .run()
      } else if ('upsert' in change) {
        const exists = await tx
          .select({ id: spoolmanSpools.id })
          .from(spoolmanSpools)
          .where(and(eq(spoolmanSpools.workspaceId, workspaceId), eq(spoolmanSpools.id, change.upsert.id)))
          .get()
        if (!exists) {
          const stored = (await tx.select({ total: count() }).from(spoolmanSpools).where(eq(spoolmanSpools.workspaceId, workspaceId)).get())
            ?.total
          if ((stored ?? 0) >= maxSpools) return { received: false as const, full: true }
        }
        const { workspaceId: _workspace, id: _id, ...values } = row(change.upsert)
        await tx
          .insert(spoolmanSpools)
          .values(row(change.upsert))
          .onConflictDoUpdate({ target: [spoolmanSpools.workspaceId, spoolmanSpools.id], set: values })
          .run()
      } else {
        await tx
          .delete(spoolmanSpools)
          .where(and(eq(spoolmanSpools.workspaceId, workspaceId), eq(spoolmanSpools.id, change.remove)))
          .run()
      }
      await tx.update(spoolmanConnections).set({ receivedAt: now }).where(eq(spoolmanConnections.workspaceId, workspaceId)).run()
      return { received: true as const, first: connection.receivedAt === null }
    })
  }

  async listSpoolmanLinks(): Promise<SpoolmanLink[]> {
    return await this.database
      .select({ filamentId: spoolmanLinks.filamentId, consumableId: spoolmanLinks.consumableId })
      .from(spoolmanLinks)
      .where(eq(spoolmanLinks.workspaceId, await this.workspace()))
      .all()
  }

  async setSpoolmanLink(filamentId: number, link: { consumableId: string | null } | undefined, now: number) {
    const workspaceId = await this.workspace()
    if (!link) {
      await this.database
        .delete(spoolmanLinks)
        .where(and(eq(spoolmanLinks.workspaceId, workspaceId), eq(spoolmanLinks.filamentId, filamentId)))
        .run()
      return
    }
    await this.database
      .insert(spoolmanLinks)
      .values({ workspaceId, filamentId, consumableId: link.consumableId, updatedAt: now })
      .onConflictDoUpdate({
        target: [spoolmanLinks.workspaceId, spoolmanLinks.filamentId],
        set: { consumableId: link.consumableId, updatedAt: now },
      })
      .run()
  }

  async listSpoolmanRestocks(): Promise<SpoolmanRestock[]> {
    const rows = await this.database
      .select()
      .from(spoolmanRestocks)
      .where(eq(spoolmanRestocks.workspaceId, await this.workspace()))
      .orderBy(desc(spoolmanRestocks.createdAt), asc(spoolmanRestocks.id))
      .all()
    return rows.map(({ workspaceId: _workspace, filamentName, grams, spoolId, error, ...restock }) => ({
      ...restock,
      ...(filamentName !== null && { filamentName }),
      ...(grams !== null && { grams }),
      ...(spoolId !== null && { spoolId }),
      ...(error !== null && { error }),
    }))
  }

  async queueSpoolmanRestocks(restocks: SpoolmanRestock[], limit: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const connected = await tx
        .select({ workspaceId: spoolmanConnections.workspaceId })
        .from(spoolmanConnections)
        .where(eq(spoolmanConnections.workspaceId, workspaceId))
        .get()
      if (!connected) return 'disconnected' as const
      const waiting =
        (
          await tx
            .select({ total: count() })
            .from(spoolmanRestocks)
            .where(and(eq(spoolmanRestocks.workspaceId, workspaceId), ne(spoolmanRestocks.status, 'created')))
            .get()
        )?.total ?? 0
      if (waiting + restocks.length > limit) return 'full' as const
      await tx
        .insert(spoolmanRestocks)
        .values(
          restocks.map((restock) => ({
            ...restock,
            workspaceId,
            filamentName: restock.filamentName ?? null,
            grams: restock.grams ?? null,
            spoolId: restock.spoolId ?? null,
            error: restock.error ?? null,
          })),
        )
        .run()
      // Spools already added are only kept to show, so the oldest of them go once there are many.
      const kept = tx
        .select({ id: spoolmanRestocks.id })
        .from(spoolmanRestocks)
        .where(and(eq(spoolmanRestocks.workspaceId, workspaceId), eq(spoolmanRestocks.status, 'created')))
        .orderBy(desc(spoolmanRestocks.updatedAt), desc(spoolmanRestocks.id))
        .limit(limit)
      await tx
        .delete(spoolmanRestocks)
        .where(
          and(eq(spoolmanRestocks.workspaceId, workspaceId), eq(spoolmanRestocks.status, 'created'), notInArray(spoolmanRestocks.id, kept)),
        )
        .run()
      return 'queued' as const
    })
  }

  async settleSpoolmanRestock(result: SpoolmanRestockResult, now: number) {
    const settled = await this.database
      .update(spoolmanRestocks)
      .set(
        'spoolId' in result
          ? { status: 'created', spoolId: result.spoolId, error: null, updatedAt: now }
          : { status: 'failed', error: result.error, updatedAt: now },
      )
      .where(
        and(
          eq(spoolmanRestocks.workspaceId, await this.workspace()),
          eq(spoolmanRestocks.id, result.id),
          ne(spoolmanRestocks.status, 'created'),
        ),
      )
      .run()
    return settled.changes > 0
  }

  async retrySpoolmanRestock(id: string, now: number) {
    const retried = await this.database
      .update(spoolmanRestocks)
      .set({ status: 'queued', error: null, updatedAt: now })
      .where(
        and(eq(spoolmanRestocks.workspaceId, await this.workspace()), eq(spoolmanRestocks.id, id), eq(spoolmanRestocks.status, 'failed')),
      )
      .run()
    return retried.changes > 0
  }

  async deleteSpoolmanRestock(id: string) {
    const deleted = await this.database
      .delete(spoolmanRestocks)
      .where(and(eq(spoolmanRestocks.workspaceId, await this.workspace()), eq(spoolmanRestocks.id, id)))
      .run()
    return deleted.changes > 0
  }

  async listStoreConnections(): Promise<StoreConnectionView[]> {
    const rows = await this.database
      .select({
        id: storeConnections.id,
        provider: storeConnections.provider,
        shop: storeConnections.shop,
        createdAt: storeConnections.createdAt,
        receivedAt: storeConnections.receivedAt,
      })
      .from(storeConnections)
      .where(eq(storeConnections.workspaceId, await this.workspace()))
      .orderBy(asc(storeConnections.createdAt), asc(storeConnections.id))
      .all()
    return rows.map(({ receivedAt, ...row }) => ({ ...row, ...(receivedAt !== null && { receivedAt }) }))
  }

  async createStoreConnection(connection: StoreConnectionRecord, now: number) {
    const created = await this.database
      .insert(storeConnections)
      .values({ ...connection, workspaceId: await this.workspace(), createdAt: now })
      .onConflictDoNothing({ target: [storeConnections.workspaceId, storeConnections.provider, storeConnections.shop] })
      .returning({ id: storeConnections.id })
      .get()
    return Boolean(created)
  }

  async storeConnection(id: string): Promise<StoreConnectionRecord | undefined> {
    const row = await this.database
      .select({
        id: storeConnections.id,
        provider: storeConnections.provider,
        shop: storeConnections.shop,
        credentialsJson: storeConnections.credentialsJson,
        webhookId: storeConnections.webhookId,
      })
      .from(storeConnections)
      .where(and(eq(storeConnections.workspaceId, await this.workspace()), eq(storeConnections.id, id)))
      .get()
    return row && { ...row, webhookId: row.webhookId ?? undefined }
  }

  /** The workspace a store webhook names by its connection, with the connection; global, since the URL is all it carries. */
  async storeConnectionForWebhook(id: string) {
    const row = await this.database
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        provider: storeConnections.provider,
        shop: storeConnections.shop,
        credentialsJson: storeConnections.credentialsJson,
        webhookId: storeConnections.webhookId,
      })
      .from(storeConnections)
      .innerJoin(organization, eq(organization.id, storeConnections.workspaceId))
      .where(eq(storeConnections.id, id))
      .get()
    if (!row) return undefined
    const { provider, shop, credentialsJson, webhookId, ...workspace } = row
    return {
      workspace,
      connection: { id, provider, shop, credentialsJson, webhookId: webhookId ?? undefined } satisfies StoreConnectionRecord,
    }
  }

  async deleteStoreConnection(id: string) {
    const deleted = await this.database
      .delete(storeConnections)
      .where(and(eq(storeConnections.workspaceId, await this.workspace()), eq(storeConnections.id, id)))
      .run()
    return deleted.changes > 0
  }

  async setStoreProductLink(connectionId: string, link: StoreProductLink, now: number) {
    const values = {
      printed: link.printed,
      modelRequestId: link.modelRequestId ?? null,
      consumableId: link.consumableId ?? null,
      updatedAt: now,
    }
    await this.database
      .insert(storeProductLinks)
      .values({ workspaceId: await this.workspace(), connectionId, productId: link.productId, ...values })
      .onConflictDoUpdate({
        target: [storeProductLinks.workspaceId, storeProductLinks.connectionId, storeProductLinks.productId],
        set: values,
      })
      .run()
  }

  async storeProductLink(connectionId: string, productId: string) {
    const row = await this.database
      .select()
      .from(storeProductLinks)
      .where(
        and(
          eq(storeProductLinks.workspaceId, await this.workspace()),
          eq(storeProductLinks.connectionId, connectionId),
          eq(storeProductLinks.productId, productId),
        ),
      )
      .get()
    return row && mapStoreProductLink(row)
  }

  async countStoreProductsWithModel(requestIds: string[]) {
    if (!requestIds.length) return 0
    const row = await this.database
      .select({ count: count() })
      .from(storeProductLinks)
      .where(and(eq(storeProductLinks.workspaceId, await this.workspace()), inArray(storeProductLinks.modelRequestId, requestIds)))
      .get()
    return row?.count ?? 0
  }

  async listStoreProducts(): Promise<StoreProductView[]> {
    const workspaceId = await this.workspace()
    // One row per product, so the list costs the products orders named, not every line ever received.
    const seen = this.database
      .select({
        connectionId: storeOrderLines.connectionId,
        productId: storeOrderLines.productId,
        orders: countDistinct(storeOrderLines.orderId).as('orders'),
        latestAt: max(storeOrderLines.receivedAt).as('latest_at'),
      })
      .from(storeOrderLines)
      .where(and(eq(storeOrderLines.workspaceId, workspaceId), isNotNull(storeOrderLines.productId)))
      .groupBy(storeOrderLines.connectionId, storeOrderLines.productId)
      .as('store_products')
    // The lines of each product's latest delivery give its title; the first of them by order and line wins.
    const latest = await this.database
      .select({
        connectionId: seen.connectionId,
        productId: seen.productId,
        orders: seen.orders,
        latestAt: seen.latestAt,
        title: storeOrderLines.title,
      })
      .from(seen)
      .innerJoin(
        storeOrderLines,
        and(
          eq(storeOrderLines.workspaceId, workspaceId),
          eq(storeOrderLines.connectionId, seen.connectionId),
          eq(storeOrderLines.productId, seen.productId),
          eq(storeOrderLines.receivedAt, seen.latestAt),
        ),
      )
      .orderBy(desc(seen.latestAt), asc(storeOrderLines.orderId), asc(storeOrderLines.lineId))
      .all()
    const links = await this.database.select().from(storeProductLinks).where(eq(storeProductLinks.workspaceId, workspaceId)).all()
    const linked = new Map(links.map((link) => [`${link.connectionId}\u0000${link.productId}`, mapStoreProductLink(link)]))
    const products = new Map<string, StoreProductView>()
    for (const { connectionId, productId, orders, title } of latest) {
      const key = `${connectionId}\u0000${productId}`
      if (products.has(key)) continue
      const link = linked.get(key)
      products.set(key, { connectionId, productId: productId!, title, orders, ...(link && { link }) })
    }
    return [...products.values()]
  }

  async listStoreModels(): Promise<StoreModelView[]> {
    const rows = await this.database
      .select({ id: requests.id, name: requests.name, fileName: requests.fileName, archivedAt: requests.archivedAt })
      .from(requests)
      .where(and(eq(requests.workspaceId, await this.workspace()), isNotNull(requests.filePath), isNotNull(requests.fileName)))
      .orderBy(desc(requests.updatedAt), asc(requests.id))
      .all()
    return rows.map(({ archivedAt, fileName, ...row }) => ({ ...row, fileName: fileName!, archived: archivedAt !== null }))
  }

  async recordStoreOrder(connectionId: string, order: StoreOrder, lineRequests: ReadonlyMap<string, NewPrintRequest>, now: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      // A line recorded before, by an earlier delivery, the same one arriving at once, or the order naming it twice, is
      // skipped by its key, so it makes nothing twice; any other failure fails the whole order. A few statements cover
      // even a large order.
      const recorded: { lineId: string; requestId?: string }[] = []
      for (const chunk of chunks(order.lines, STORE_LINES_PER_STATEMENT)) {
        const inserted = await tx
          .insert(storeOrderLines)
          .values(
            chunk.map((line) => ({
              workspaceId,
              connectionId,
              orderId: order.id,
              lineId: line.id,
              orderNumber: order.number,
              productId: line.productId,
              title: line.title,
              quantity: line.quantity,
              receivedAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ lineId: storeOrderLines.lineId })
          .all()
        recorded.push(...inserted)
      }
      for (const line of recorded) {
        const request = lineRequests.get(line.lineId)
        if (!request) continue
        line.requestId = crypto.randomUUID()
        await this.insertRequest(tx, line.requestId, request)
        await tx
          .update(storeOrderLines)
          .set({ requestId: line.requestId })
          .where(
            and(
              eq(storeOrderLines.workspaceId, workspaceId),
              eq(storeOrderLines.connectionId, connectionId),
              eq(storeOrderLines.orderId, order.id),
              eq(storeOrderLines.lineId, line.lineId),
            ),
          )
          .run()
      }
      await tx
        .update(storeConnections)
        .set({ receivedAt: now })
        .where(and(eq(storeConnections.workspaceId, workspaceId), eq(storeConnections.id, connectionId)))
        .run()
      return recorded
    })
  }

  async requestStoreOrder(requestId: string): Promise<RequestStoreOrder | undefined> {
    const workspaceId = await this.workspace()
    return await this.database
      .select({ provider: storeConnections.provider, orderNumber: storeOrderLines.orderNumber })
      .from(storeOrderLines)
      .innerJoin(
        storeConnections,
        and(eq(storeConnections.workspaceId, storeOrderLines.workspaceId), eq(storeConnections.id, storeOrderLines.connectionId)),
      )
      .where(and(eq(storeOrderLines.workspaceId, workspaceId), eq(storeOrderLines.requestId, requestId)))
      .limit(1)
      .get()
  }

  async storeRequestsWaitingForModel(connectionId: string, productId: string) {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({ id: requests.id })
      .from(storeOrderLines)
      .innerJoin(requests, and(eq(requests.workspaceId, storeOrderLines.workspaceId), eq(requests.id, storeOrderLines.requestId)))
      .where(
        and(
          eq(storeOrderLines.workspaceId, workspaceId),
          eq(storeOrderLines.connectionId, connectionId),
          eq(storeOrderLines.productId, productId),
          isNull(requests.filePath),
          // A request with an unfinished operation, such as a copy still running, gets its model from that one.
          notExists(
            this.database
              .select({ id: operations.id })
              .from(operations)
              .where(
                and(
                  eq(operations.workspaceId, requests.workspaceId),
                  eq(operations.requestId, requests.id),
                  ne(operations.state, 'committed'),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(storeOrderLines.receivedAt), asc(storeOrderLines.orderId), asc(storeOrderLines.lineId))
      .all()
    return rows.map(({ id }) => id)
  }

  async listPendingOrders(since: number): Promise<PendingOrder[]> {
    const rows = await this.database
      .select()
      .from(pendingOrders)
      .where(this.pendingOrderWhere(await this.workspace(), since))
      .orderBy(desc(pendingOrders.receivedAt), asc(pendingOrders.id))
      .all()
    return rows.map((row) => mapPendingOrder(row))
  }

  async pendingOrder(id: string, since: number): Promise<PendingOrder | undefined> {
    const row = await this.database
      .select()
      .from(pendingOrders)
      .where(this.pendingOrderWhere(await this.workspace(), since, id))
      .get()
    return row && mapPendingOrder(row)
  }

  async receivePendingOrder({ lines, currency, ...order }: ReceivedOrder) {
    const received = await this.database
      .insert(pendingOrders)
      .values({ ...order, workspaceId: await this.workspace(), currency: currency ?? null, linesJson: JSON.stringify(lines) })
      .onConflictDoNothing()
      .run()
    return received.changes > 0
  }

  async resolvePendingOrder(id: string, since: number, now: number, events: UsageEvent[] = []) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      // Only the first of two confirmations matches a row still unresolved; the other writes nothing.
      const resolved = await tx
        .update(pendingOrders)
        .set({ resolvedAt: now, currency: null, linesJson: '[]' })
        .where(this.pendingOrderWhere(workspaceId, since, id))
        .run()
      if (resolved.changes === 0) return false
      await this.insertUsageEvents(tx, workspaceId, events)
      return true
    })
  }

  async prunePendingOrders(before: number) {
    const pruned = await this.database
      .delete(pendingOrders)
      .where(and(eq(pendingOrders.workspaceId, await this.workspace()), lte(pendingOrders.receivedAt, before)))
      .run()
    return pruned.changes
  }

  async listWebhookEndpoints() {
    const rows = await this.database
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.workspaceId, await this.workspace()))
      .orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id))
      .all()
    return rows.map(mapWebhookEndpoint)
  }

  /** Adds an endpoint unless the workspace already has the most it may; false when it has, checked under the workspace lock. */
  async createWebhookEndpoint(endpoint: { id: string; url: string; events: WebhookEventType[]; secretEncrypted: string }, now: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      await this.lockWorkspace(tx, workspaceId)
      const existing = await tx
        .select({ id: webhookEndpoints.id })
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.workspaceId, workspaceId))
        .all()
      if (existing.length >= MAX_WEBHOOK_ENDPOINTS) return false
      await tx
        .insert(webhookEndpoints)
        .values({
          workspaceId,
          id: endpoint.id,
          url: endpoint.url,
          eventsJson: JSON.stringify(endpoint.events),
          enabled: true,
          secretEncrypted: endpoint.secretEncrypted,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      return true
    })
  }

  /**
   * Changes an endpoint's events or switch; turning it on starts its failing streak afresh and clears an automatic
   * switch-off. Its URL never changes, so its signing secret is only ever shared with the receiver it was made for.
   */
  async updateWebhookEndpoint(id: string, changes: { events?: WebhookEventType[]; enabled?: boolean }, now: number) {
    const updated = await this.database
      .update(webhookEndpoints)
      .set({
        ...(changes.events === undefined ? {} : { eventsJson: JSON.stringify(changes.events) }),
        ...(changes.enabled === undefined ? {} : { enabled: changes.enabled, failingSince: null, switchedOffAt: null }),
        updatedAt: now,
      })
      .where(and(eq(webhookEndpoints.workspaceId, await this.workspace()), eq(webhookEndpoints.id, id)))
      .run()
    return updated.changes === 1
  }

  /** Deletes an endpoint with its deliveries; events no other delivery needs go with the next prune. */
  async deleteWebhookEndpoint(id: string) {
    const deleted = await this.database
      .delete(webhookEndpoints)
      .where(and(eq(webhookEndpoints.workspaceId, await this.workspace()), eq(webhookEndpoints.id, id)))
      .run()
    return deleted.changes === 1
  }

  /** An endpoint's newest deliveries with the type of event each carries, for its delivery log. */
  async listWebhookDeliveries(endpointId: string, limit: number): Promise<WebhookDeliveryLogEntry[]> {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        id: webhookDeliveries.id,
        type: webhookOutbox.type,
        status: webhookDeliveries.status,
        attempts: webhookDeliveries.attempts,
        attemptBase: webhookDeliveries.attemptBase,
        responseStatus: webhookDeliveries.responseStatus,
        durationMs: webhookDeliveries.durationMs,
        error: webhookDeliveries.error,
        createdAt: webhookDeliveries.createdAt,
        nextAttemptAt: webhookDeliveries.nextAttemptAt,
      })
      .from(webhookDeliveries)
      .innerJoin(
        webhookOutbox,
        and(eq(webhookOutbox.workspaceId, webhookDeliveries.workspaceId), eq(webhookOutbox.id, webhookDeliveries.eventId)),
      )
      .where(and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.endpointId, endpointId)))
      .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
      .limit(limit)
      .all()
    return rows.map((row) => ({
      id: row.id,
      type: row.type as WebhookSentType,
      status: row.status,
      attempts: row.attempts - row.attemptBase,
      responseStatus: row.responseStatus ?? undefined,
      durationMs: row.durationMs ?? undefined,
      error: row.error ?? undefined,
      createdAt: row.createdAt,
      nextAttemptAt: row.status === 'pending' ? (row.nextAttemptAt ?? undefined) : undefined,
    }))
  }

  /**
   * Queues the test event for one endpoint alone, due at once; false when the endpoint is gone or off, since a claim
   * would refuse it. Its `id` is new each time, so a receiver that dedupes still sees every test.
   */
  async queueWebhookTestEvent(endpointId: string, data: WebhookTestData, now: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const endpoint = await tx
        .select({ id: webhookEndpoints.id })
        .from(webhookEndpoints)
        .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.enabled, true)))
        .get()
      if (!endpoint) return false
      const eventId = crypto.randomUUID()
      await tx
        .insert(webhookOutbox)
        .values({ workspaceId, id: eventId, type: WEBHOOK_TEST_EVENT_TYPE, payloadJson: JSON.stringify(data), createdAt: now })
        .run()
      await tx
        .insert(webhookDeliveries)
        .values({
          workspaceId,
          id: crypto.randomUUID(),
          endpointId,
          eventId,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
        })
        .run()
      return true
    })
  }

  /**
   * Makes a failed delivery pending again with a fresh run of attempts, due at once. It keeps its `id` and its event's,
   * so a receiver that handled it after all can dedupe. Its attempt counter carries on from where it stopped, with the
   * run counted from `attemptBase`, so a sender still holding an earlier attempt can never record over a new one. It
   * counts as made now, so the delivery log keeps it, and its event, for the whole retention period after the resend.
   */
  async resendWebhookDelivery(id: string, now: number) {
    const resent = await this.database
      .update(webhookDeliveries)
      .set({
        status: 'pending',
        attemptBase: sql`${webhookDeliveries.attempts}`,
        createdAt: now,
        nextAttemptAt: now,
        completedAt: null,
        lastAttemptAt: null,
        responseStatus: null,
        durationMs: null,
        error: null,
      })
      .where(
        and(
          eq(webhookDeliveries.workspaceId, await this.workspace()),
          eq(webhookDeliveries.id, id),
          eq(webhookDeliveries.status, 'failed'),
        ),
      )
      .run()
    return resent.changes === 1
  }

  /** Every workspace with a delivery due on an enabled endpoint; deployment-wide, so the delivery sweep can scope to each. */
  async workspacesWithDueWebhookDeliveries(now: number) {
    const rows = await this.database
      .selectDistinct({ workspaceId: webhookDeliveries.workspaceId })
      .from(webhookDeliveries)
      .innerJoin(
        webhookEndpoints,
        and(eq(webhookEndpoints.workspaceId, webhookDeliveries.workspaceId), eq(webhookEndpoints.id, webhookDeliveries.endpointId)),
      )
      .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, now), eq(webhookEndpoints.enabled, true)))
      .all()
    return rows.map(({ workspaceId }) => workspaceId)
  }

  /** Pending deliveries to enabled endpoints whose next attempt is due, longest waiting first. */
  async dueWebhookDeliveries(now: number, limit: number): Promise<DueWebhookDelivery[]> {
    const workspaceId = await this.workspace()
    const rows = await this.database
      .select({
        id: webhookDeliveries.id,
        endpointId: webhookDeliveries.endpointId,
        attempts: webhookDeliveries.attempts,
        attemptBase: webhookDeliveries.attemptBase,
        eventId: webhookOutbox.id,
        type: webhookOutbox.type,
        payloadJson: webhookOutbox.payloadJson,
        createdAt: webhookOutbox.createdAt,
      })
      .from(webhookDeliveries)
      .innerJoin(
        webhookEndpoints,
        and(eq(webhookEndpoints.workspaceId, webhookDeliveries.workspaceId), eq(webhookEndpoints.id, webhookDeliveries.endpointId)),
      )
      .innerJoin(
        webhookOutbox,
        and(eq(webhookOutbox.workspaceId, webhookDeliveries.workspaceId), eq(webhookOutbox.id, webhookDeliveries.eventId)),
      )
      .where(
        and(
          eq(webhookDeliveries.workspaceId, workspaceId),
          eq(webhookDeliveries.status, 'pending'),
          lte(webhookDeliveries.nextAttemptAt, now),
          eq(webhookEndpoints.enabled, true),
        ),
      )
      .orderBy(asc(webhookDeliveries.nextAttemptAt), asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id))
      .limit(limit)
      .all()
    return rows.map((row) => ({
      id: row.id,
      endpointId: row.endpointId,
      attempts: row.attempts,
      attemptBase: row.attemptBase,
      event: {
        id: row.eventId,
        type: row.type as WebhookSentType,
        createdAt: row.createdAt,
        data: JSON.parse(row.payloadJson) as unknown,
      },
    }))
  }

  /**
   * Takes a due delivery's next attempt, unless another sweep took it first or its endpoint is off: counts the attempt,
   * holds the delivery until `heldUntil`, so a sender that dies mid-attempt leaves it due again then instead of losing
   * it, and returns where to send it. The endpoint's row is locked first, so switching it off either lands before the
   * claim, which then fails, or waits until the claim is made.
   */
  async claimWebhookDelivery(id: string, attempts: number, now: number, heldUntil: number): Promise<WebhookDestination | undefined> {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx) => {
      const delivery = await tx
        .select({ endpointId: webhookDeliveries.endpointId })
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.id, id)))
        .get()
      if (!delivery) return undefined
      const endpoint = and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, delivery.endpointId))
      const enabled = await tx
        .update(webhookEndpoints)
        .set({ updatedAt: sql`${webhookEndpoints.updatedAt}` })
        .where(and(endpoint, eq(webhookEndpoints.enabled, true)))
        .run()
      if (enabled.changes !== 1) return undefined
      const claimed = await tx
        .update(webhookDeliveries)
        .set({ attempts: attempts + 1, nextAttemptAt: heldUntil, lastAttemptAt: now })
        .where(
          and(
            eq(webhookDeliveries.workspaceId, workspaceId),
            eq(webhookDeliveries.id, id),
            eq(webhookDeliveries.status, 'pending'),
            eq(webhookDeliveries.attempts, attempts),
            lte(webhookDeliveries.nextAttemptAt, now),
          ),
        )
        .run()
      if (claimed.changes !== 1) return undefined
      return await tx
        .select({ url: webhookEndpoints.url, secretEncrypted: webhookEndpoints.secretEncrypted })
        .from(webhookEndpoints)
        .where(endpoint)
        .get()
    })
  }

  /**
   * Records attempt number `attempt` of a delivery, unless a later attempt has been claimed since, and keeps its
   * endpoint's failing streak: a delivered event ends it, and a failed attempt starts it if none is running. A failed
   * attempt that finds the streak long enough switches the endpoint off in the same transaction, so a delivery that
   * succeeded meanwhile always wins; `switchedOff` is true only for the attempt that switched it off.
   */
  async recordWebhookAttempt(id: string, attempt: number, record: WebhookAttemptRecord, now: number) {
    const workspaceId = await this.workspace()
    return await this.database.transaction(async (tx): Promise<{ switchedOff: boolean }> => {
      const delivery = and(
        eq(webhookDeliveries.workspaceId, workspaceId),
        eq(webhookDeliveries.id, id),
        eq(webhookDeliveries.attempts, attempt),
      )
      const row = await tx.select({ endpointId: webhookDeliveries.endpointId }).from(webhookDeliveries).where(delivery).get()
      if (!row) return { switchedOff: false }
      const done = record.outcome !== 'retry'
      const recorded = await tx
        .update(webhookDeliveries)
        .set({
          status: record.outcome === 'retry' ? 'pending' : record.outcome,
          nextAttemptAt: done ? null : record.retryAt,
          responseStatus: record.responseStatus ?? null,
          durationMs: Math.round(record.durationMs),
          error: record.error ?? null,
          completedAt: done ? now : null,
        })
        .where(delivery)
        .run()
      if (recorded.changes !== 1) return { switchedOff: false }
      const endpoint = and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.id, row.endpointId))
      if (record.outcome === 'succeeded') {
        await tx.update(webhookEndpoints).set({ failingSince: null }).where(endpoint).run()
        return { switchedOff: false }
      }
      await tx
        .update(webhookEndpoints)
        .set({ failingSince: sql`coalesce(${webhookEndpoints.failingSince}, ${now})` })
        .where(endpoint)
        .run()
      const failing = await tx.select({ failingSince: webhookEndpoints.failingSince }).from(webhookEndpoints).where(endpoint).get()
      if (!failing?.failingSince || !webhookSwitchOffDue(failing.failingSince, now)) return { switchedOff: false }
      const switched = await tx
        .update(webhookEndpoints)
        .set({ enabled: false, switchedOffAt: now, updatedAt: now })
        .where(and(endpoint, eq(webhookEndpoints.enabled, true), eq(webhookEndpoints.failingSince, failing.failingSince)))
        .run()
      return { switchedOff: switched.changes === 1 }
    })
  }

  /** Deletes deliveries made, or last resent, before `before`, then events no delivery needs any more. */
  async pruneWebhookDeliveries(before: number) {
    const workspaceId = await this.workspace()
    const pruned = await this.database
      .delete(webhookDeliveries)
      .where(and(eq(webhookDeliveries.workspaceId, workspaceId), lt(webhookDeliveries.createdAt, before)))
      .run()
    await this.database
      .delete(webhookOutbox)
      .where(
        and(
          eq(webhookOutbox.workspaceId, workspaceId),
          notExists(
            this.database
              .select({ id: webhookDeliveries.id })
              .from(webhookDeliveries)
              .where(and(eq(webhookDeliveries.workspaceId, workspaceId), eq(webhookDeliveries.eventId, webhookOutbox.id))),
          ),
        ),
      )
      .run()
    return pruned.changes
  }

  /** Orders received after `since` that nobody confirmed or discarded yet. */
  private pendingOrderWhere(workspaceId: string, since: number, id?: string) {
    return and(
      eq(pendingOrders.workspaceId, workspaceId),
      id === undefined ? undefined : eq(pendingOrders.id, id),
      gt(pendingOrders.receivedAt, since),
      isNull(pendingOrders.resolvedAt),
    )
  }

  async deleteInvite(id: string) {
    await this.database
      .delete(invites)
      .where(and(eq(invites.workspaceId, await this.workspace()), eq(invites.id, id), isNull(invites.usedAt)))
      .run()
  }

  async beginOperation(id: string, payload: OperationPayload, at?: number) {
    if (payload.kind === 'upload') return await this.beginUploadOperation(id, payload)
    const now = at ?? Date.now()
    const workspaceId = await this.workspace()
    const request = await this.database
      .select({ id: requests.id })
      .from(requests)
      .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, payload.requestId)))
      .get()
    if (!request) throw new Response('request not found', { status: 404 })
    try {
      await this.database
        .insert(operations)
        .values({
          id,
          workspaceId,
          kind: payload.kind,
          requestId: payload.requestId,
          payloadJson: JSON.stringify(payload),
          state: 'prepared',
          createdAt: now,
          updatedAt: now,
        })
        .run()
    } catch (error) {
      if (this.backend.isUniqueConstraintError(error))
        throw new Response('another operation is already running for this request', { status: 409 })
      throw error
    }
  }

  async beginUploadOperation(id: string, payload: UploadOperation | AttachOperation) {
    const now = Date.now()
    await this.database.transaction(async (tx) => {
      const completed = await this.getCompletedUploadFrom(tx, payload.uploadId, payload.ownerId)
      if (completed) return
      const upload = await tx
        .select({ id: uploadSessions.id })
        .from(uploadSessions)
        .where(
          and(
            eq(uploadSessions.workspaceId, await this.workspace()),
            eq(uploadSessions.id, payload.uploadId),
            eq(uploadSessions.ownerId, payload.ownerId),
          ),
        )
        .get()
      if (!upload) throw new Response('upload session not found', { status: 404 })
      await tx
        .insert(operations)
        .values({
          id,
          workspaceId: await this.workspace(),
          kind: payload.kind,
          requestId: payload.requestId,
          uploadId: payload.uploadId,
          payloadJson: JSON.stringify(payload),
          state: 'prepared',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run()
    })
  }

  async claimOperation(id: string, updatedAt: number, now: number) {
    const claimed = await this.database
      .update(operations)
      // Always a new value, even within the millisecond it was read, so a second claim of the same read fails.
      .set({ updatedAt: Math.max(now, updatedAt + 1) })
      .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id), eq(operations.updatedAt, updatedAt)))
      .run()
    return claimed.changes > 0
  }

  async markOperationAssetsMoved(id: string) {
    await this.database
      .update(operations)
      .set({ state: 'assets_moved', updatedAt: Date.now() })
      .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id), eq(operations.state, 'prepared')))
      .run()
  }

  async completeMoveOperation(
    id: string,
    input: { id: string; from: string; to: string; count: number; filePath: string; order?: number; movedAt?: number },
  ) {
    await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'move')
      if (!operation) return
      const storedInput = {
        id: operation.payload.requestId,
        from: operation.payload.fromStatus,
        to: operation.payload.toStatus,
        count: operation.payload.count,
        filePath: operation.payload.destinationPath,
        order: operation.payload.order,
        movedAt: operation.payload.movedAt,
      }
      if (
        input.id !== storedInput.id ||
        input.from !== storedInput.from ||
        input.to !== storedInput.to ||
        input.count !== storedInput.count ||
        input.filePath !== storedInput.filePath ||
        input.order !== storedInput.order ||
        input.movedAt !== storedInput.movedAt
      )
        throw new Error('operation payload mismatch')
      if (operation.state === 'committed') return
      await this.moveCopies(storedInput, tx)
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
    })
  }

  async completeDeleteOperation(id: string, requestId: string) {
    await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'delete')
      if (!operation) return
      if (requestId !== operation.payload.requestId) throw new Error('operation payload mismatch')
      if (operation.state === 'committed') return
      await this.deleteRequest(operation.payload.requestId, tx)
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
    })
  }

  async completeUploadOperation(id: string, payload: UploadOperation) {
    return await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'upload')
      if (!operation) throw new Error('upload operation is missing')
      const normalizedPayload = JSON.parse(JSON.stringify(payload)) as UploadOperation
      if (!isDeepStrictEqual(normalizedPayload, operation.payload)) throw new Error('operation payload mismatch')
      const completed = await this.getCompletedUploadFrom(tx, operation.payload.uploadId, operation.payload.ownerId)
      if (completed) return completed
      await this.insertRequest(tx, operation.payload.requestId, {
        ...(await this.withStoredInventory(tx, operation.payload.request)),
        filePath: operation.payload.destinationPath,
      })
      await tx
        .update(uploadSessions)
        .set({ completedRequestId: operation.payload.requestId, bytes: 0 })
        .where(
          and(
            eq(uploadSessions.workspaceId, await this.workspace()),
            eq(uploadSessions.id, operation.payload.uploadId),
            eq(uploadSessions.ownerId, operation.payload.ownerId),
          ),
        )
        .run()
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
      return operation.payload.requestId
    })
  }

  async completeAttachOperation(id: string, payload: AttachOperation) {
    return await this.database.transaction(async (tx) => {
      // A live completion and a start-up replay of the same upload can run at once. Under the lock the second reads the
      // upload the first completed, rather than putting the model on again and starting another model revision.
      await this.lockWorkspace(tx, await this.workspace())
      const operation = await this.operationForCompletion(tx, id, 'attach')
      if (!operation) throw new Error('attach operation is missing')
      const normalizedPayload = JSON.parse(JSON.stringify(payload)) as AttachOperation
      if (!isDeepStrictEqual(normalizedPayload, operation.payload)) throw new Error('operation payload mismatch')
      const completed = await this.getCompletedUploadFrom(tx, operation.payload.uploadId, operation.payload.ownerId)
      if (completed) return { requestId: completed, unreplaced: [] }
      const now = Date.now()
      const request = and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, operation.payload.requestId))
      // Held from here, so the files read below are the ones the write clears, even one a pass records meanwhile. The
      // no-op write leaves `file_name`, and so the model revision, alone.
      await tx
        .update(requests)
        .set({ updatedAt: sql`${requests.updatedAt}` })
        .where(request)
        .run()
      // A replacement invalidates everything derived from the old mesh, so the request drops back to the
      // state a fresh upload starts in and every generation stage is queued again. An upload that read the request
      // before another upload put a model on it carries no replacement, yet replaces that model here.
      const current = await tx
        .select({
          filePath: requests.filePath,
          thumbnailPath: requests.thumbnailPath,
          previewPath: requests.previewPath,
          meshPath: requests.meshPath,
        })
        .from(requests)
        .where(request)
        .get()
      const replacing = operation.payload.replaced !== undefined || !!current?.filePath
      // What the request names now and the upload read too late to move aside, bar a key the new model's pass writes.
      const named = new Set(operation.payload.replaced?.map((asset) => asset.originalPath))
      const unreplaced = requestAssetPaths({
        filePath: current?.filePath ?? undefined,
        thumbnailPath: current?.thumbnailPath ?? undefined,
        previewPath: current?.previewPath ?? undefined,
        meshPath: current?.meshPath ?? undefined,
      }).filter((path) => !named.has(path) && !requestKeepsAsset({ filePath: operation.payload.destinationPath }, path))
      const derived = {
        thumbnailPath: null,
        previewPath: null,
        meshPath: null,
        assetsGeneratedAt: null,
        modelWidthMm: null,
        modelDepthMm: null,
        modelHeightMm: null,
        modelVolumeMm3: null,
        modelSurfaceAreaMm2: null,
      }
      // A transaction that changes both a request and its existing stages writes the request first, as this one does, so
      // the two cannot each hold a row the other waits for.
      await tx
        .update(requests)
        .set({
          // Writing the file name starts a new model revision (the `requests_model_revision` trigger), the first model's too.
          fileName: operation.payload.fileName,
          filePath: operation.payload.destinationPath,
          updatedAt: now,
          ...(replacing ? derived : {}),
        })
        .where(request)
        .run()
      if (replacing) {
        // A replacement under the same file name keeps the model's key, so its estimate, and any claim out on the old
        // bytes, goes with the old model here rather than staying current.
        await tx
          .delete(estimateJobs)
          .where(and(eq(estimateJobs.workspaceId, await this.workspace()), eq(estimateJobs.requestId, operation.payload.requestId)))
          .run()
        await tx
          .update(assetGenerationJobs)
          .set({ ...requeuedAssetJob, queuedAt: now })
          .where(
            and(
              eq(assetGenerationJobs.workspaceId, await this.workspace()),
              eq(assetGenerationJobs.requestId, operation.payload.requestId),
            ),
          )
          .run()
      }
      await tx
        .update(uploadSessions)
        .set({ completedRequestId: operation.payload.requestId, bytes: 0 })
        .where(
          and(
            eq(uploadSessions.workspaceId, await this.workspace()),
            eq(uploadSessions.id, operation.payload.uploadId),
            eq(uploadSessions.ownerId, operation.payload.ownerId),
          ),
        )
        .run()
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
      await this.recordRequestEvent(tx, 'request.updated', operation.payload.requestId)
      return { requestId: operation.payload.requestId, unreplaced }
    })
  }

  async completeRepeatOperation(id: string, payload: RepeatOperation) {
    return await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'repeat')
      if (!operation) throw new Error('repeat operation is missing')
      const normalizedPayload = JSON.parse(JSON.stringify(payload)) as RepeatOperation
      if (!isDeepStrictEqual(normalizedPayload, operation.payload)) throw new Error('operation payload mismatch')
      const existing = await this.getRequestFrom(tx, operation.payload.newRequestId)
      if (!existing) {
        await this.insertRequest(tx, operation.payload.newRequestId, {
          ...(await this.withStoredInventory(tx, operation.payload.request)),
          filePath: operation.payload.destinationPath,
        })
      }
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
        .run()
      return operation.payload.newRequestId
    })
  }

  async completeCopyModelOperation(id: string, payload: CopyModelOperation) {
    return await this.database.transaction(async (tx) => {
      const operation = await this.operationForCompletion(tx, id, 'copyModel')
      // An account deletion ended the copy; the caller removes its file.
      if (!operation) return false
      const normalizedPayload = JSON.parse(JSON.stringify(payload)) as CopyModelOperation
      if (!isDeepStrictEqual(normalizedPayload, operation.payload)) throw new Error('operation payload mismatch')
      const workspaceId = await this.workspace()
      // A request that got a model meanwhile keeps it; the copy is then left for the caller to remove. Writing the file
      // name starts a new model revision (the `requests_model_revision` trigger), so plates recorded while the request
      // had only a link stop counting against a model they may not have printed.
      const copied = await tx
        .update(requests)
        .set({
          fileName: operation.payload.fileName,
          filePath: operation.payload.destinationPath,
          updatedAt: Date.now(),
        })
        .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, operation.payload.requestId), isNull(requests.filePath)))
        .run()
      if (copied.changes > 0) await this.recordRequestEvent(tx, 'request.updated', operation.payload.requestId)
      await tx
        .update(operations)
        .set({ state: 'committed', updatedAt: Date.now() })
        .where(and(eq(operations.workspaceId, workspaceId), eq(operations.id, id)))
        .run()
      return copied.changes > 0
    })
  }

  private async operationForCompletion<K extends OperationPayload['kind']>(database: DatabaseExecutor, id: string, kind: K) {
    const operation = await database
      .select({ kind: operations.kind, state: operations.state, payloadJson: operations.payloadJson })
      .from(operations)
      .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id)))
      .get()
    if (!operation) return undefined
    const payload = parseOperationPayload(operation.payloadJson)
    if (operation.kind !== kind || payload.kind !== kind) throw new Error('operation kind mismatch')
    return { state: operation.state, payload: payload as Extract<OperationPayload, { kind: K }> }
  }

  async listOperations(updatedBefore?: number) {
    const workspaceId = await this.workspace()
    return (
      await this.database
        .select({ id: operations.id, state: operations.state, payloadJson: operations.payloadJson, updatedAt: operations.updatedAt })
        .from(operations)
        .where(
          updatedBefore === undefined
            ? eq(operations.workspaceId, workspaceId)
            : and(eq(operations.workspaceId, workspaceId), lt(operations.updatedAt, updatedBefore)),
        )
        .orderBy(operations.createdAt)
        .all()
    ).map((row) => ({
      id: row.id,
      state: row.state,
      payload: parseOperationPayload(row.payloadJson),
      updatedAt: row.updatedAt,
    }))
  }

  async finishOperation(id: string) {
    await this.database
      .delete(operations)
      .where(and(eq(operations.workspaceId, await this.workspace()), eq(operations.id, id), eq(operations.state, 'committed')))
      .run()
  }
  async abandonOperation(id: string) {
    const workspaceId = await this.workspace()
    await this.managedStorageTransaction(async (tx) => {
      const row = await tx
        .select({ payloadJson: operations.payloadJson })
        .from(operations)
        .where(and(eq(operations.workspaceId, workspaceId), eq(operations.id, id)))
        .get()
      await tx
        .delete(operations)
        .where(and(eq(operations.workspaceId, workspaceId), eq(operations.id, id)))
        .run()
      if (!row) return
      const payload = parseOperationPayload(row.payloadJson)
      if (payload.kind !== 'upload') return
      // Nothing landed at the destination, so the finalize reservation has to go back to the
      // account; otherwise the session keeps it forever and expireUploads never reclaims the row.
      const ownerId = await this.lockManagedStorageHolder(tx)
      if (!ownerId) return
      await this.settleUploadFinalize(tx, workspaceId, ownerId, payload.uploadId, 0)
    })
  }

  private async hydrate(database: DatabaseExecutor, row: RequestRow) {
    const states = await database
      .select()
      .from(requestStatuses)
      .where(and(eq(requestStatuses.workspaceId, row.workspaceId), eq(requestStatuses.requestId, row.id)))
      .all()
    return mapRequest(row, states)
  }

  private async hydrateRows(rows: RequestRow[]) {
    if (rows.length === 0) return []
    const states = await this.database
      .select()
      .from(requestStatuses)
      .where(
        and(
          eq(requestStatuses.workspaceId, await this.workspace()),
          inArray(
            requestStatuses.requestId,
            rows.map((row) => row.id),
          ),
        ),
      )
      .all()
    const byRequest = new Map<string, typeof states>()
    for (const state of states) {
      const current = byRequest.get(state.requestId) ?? []
      current.push(state)
      byRequest.set(state.requestId, current)
    }
    return rows.map((row) => mapRequest(row, byRequest.get(row.id) ?? []))
  }

  private async requestConditions(filters: RequestFilters, query: RequestQuery, options: RequestFilterOptions = {}) {
    const profiles = filters.printType ? await this.listInventory('printers') : []
    return requestConditions(await this.workspace(), filters, query, profiles, options)
  }
  /** A journaled request without the printer or material that was deleted since, so replaying the journal lands it unassigned and in the default material. */
  private async withStoredInventory<Request extends Pick<NewPrintRequest, 'printerId' | 'materialId'>>(
    db: DatabaseExecutor,
    request: Request,
  ) {
    const workspaceId = await this.workspace()
    const printer = request.printerId
      ? await db
          .select({ id: printers.id })
          .from(printers)
          .where(and(eq(printers.workspaceId, workspaceId), eq(printers.id, request.printerId)))
          .get()
      : undefined
    const material = request.materialId
      ? await db
          .select({ id: consumables.id })
          .from(consumables)
          .where(and(eq(consumables.workspaceId, workspaceId), eq(consumables.id, request.materialId)))
          .get()
      : undefined
    return { ...request, printerId: printer?.id, materialId: material?.id }
  }

  private async insertRequest(db: DatabaseExecutor, id: string, request: NewPrintRequest) {
    const now = Date.now()
    const workspaceId = await this.workspace()
    const hasFile = Boolean(request.fileName && request.filePath)
    if (hasFile !== Boolean(request.fileName) || hasFile !== Boolean(request.filePath) || (!hasFile && !request.sourceUrl?.trim())) {
      throw new Response('invalid request source', { status: 400 })
    }
    const number = await this.takeRequestNumbers(db, workspaceId, 1)
    // Requests stored by a release before numbering have none; they take numbers ahead of this one, oldest first.
    const unnumbered = await db
      .select({ id: requests.id })
      .from(requests)
      .where(and(eq(requests.workspaceId, workspaceId), isNull(requests.number)))
      .orderBy(asc(requests.createdAt), asc(requests.id))
      .all()
    const last = unnumbered.length ? await this.takeRequestNumbers(db, workspaceId, unnumbered.length) : number
    for (const [index, row] of unnumbered.entries()) {
      await db
        .update(requests)
        .set({ number: number + index })
        .where(and(eq(requests.workspaceId, workspaceId), eq(requests.id, row.id)))
        .run()
    }
    await db
      .insert(requests)
      .values({
        id,
        workspaceId,
        number: last,
        name: request.name,
        fileName: request.fileName,
        filePath: request.filePath,
        quantity: request.quantity,
        ownerUserId: request.ownerUserId,
        contactName: request.contact?.name,
        contactEmail: request.contact?.email,
        trackingToken: newTrackingToken(),
        notes: request.notes,
        sourceUrl: request.sourceUrl,
        sourceImageUrl: request.sourceImageUrl,
        thumbnailPath: request.thumbnailPath,
        previewPath: request.previewPath,
        meshPath: request.meshPath,
        printType: request.printerId ? null : request.requestedPrintType,
        printerId: request.printerId,
        automaticPrinterAssignment: request.automaticPrinterAssignment ?? false,
        materialId: request.materialId,
        ...(request.publicIntake && {
          intake: 'public_form' as const,
          quoteJson: request.publicIntake.quote ? JSON.stringify(request.publicIntake.quote) : null,
          confirmationTokenHash: request.publicIntake.confirmationTokenHash,
        }),
        createdAt: now,
        updatedAt: now,
      })
      .run()
    await db
      .insert(requestStatuses)
      .values(
        workflow.statuses.map((status) => ({
          workspaceId,
          requestId: id,
          statusId: status.id,
          quantity: status.id === initialStatus().id ? request.quantity : 0,
        })),
      )
      .run()
    if (hasFile) {
      await db
        .insert(assetGenerationJobs)
        .values([
          {
            workspaceId,
            requestId: id,
            stage: 'geometry',
            status: 'pending',
            queuedAt: now,
          },
          {
            workspaceId,
            requestId: id,
            stage: 'thumbnail',
            status: request.thumbnailPath ? 'ready' : 'pending',
            queuedAt: now,
            finishedAt: request.thumbnailPath ? now : null,
          },
          {
            workspaceId,
            requestId: id,
            stage: 'preview',
            status: request.previewPath ? 'ready' : 'pending',
            queuedAt: now,
            finishedAt: request.previewPath ? now : null,
          },
        ])
        .run()
    }
    await this.recordRequestEvent(db, 'request.created', id)
  }

  async reconcileWorkflow() {
    await this.database.transaction(async (tx) => {
      const workspaceId = await this.workspace()
      const configured = new Set(workflow.statuses.map((status) => status.id))
      const workspaceRequestIds = tx.select({ id: requests.id }).from(requests).where(eq(requests.workspaceId, workspaceId))
      const existing = await tx
        .selectDistinct({ statusId: requestStatuses.statusId })
        .from(requestStatuses)
        .where(and(eq(requestStatuses.workspaceId, workspaceId), inArray(requestStatuses.requestId, workspaceRequestIds)))
        .all()
      for (const { statusId } of existing) {
        if (configured.has(statusId)) continue
        const used = await tx
          .select({ requestId: requestStatuses.requestId })
          .from(requestStatuses)
          .where(
            and(
              inArray(requestStatuses.requestId, workspaceRequestIds),
              eq(requestStatuses.workspaceId, workspaceId),
              eq(requestStatuses.statusId, statusId),
              gt(requestStatuses.quantity, 0),
            ),
          )
          .limit(1)
          .get()
        if (used) throw new Error(`workflow status ${statusId} still has copies and cannot be removed`)
        await tx
          .delete(requestStatuses)
          .where(
            and(
              eq(requestStatuses.workspaceId, workspaceId),
              inArray(requestStatuses.requestId, workspaceRequestIds),
              eq(requestStatuses.statusId, statusId),
            ),
          )
          .run()
      }
      const requestIds = await workspaceRequestIds.all()
      const statuses = requestIds.flatMap(({ id }) =>
        workflow.statuses.map((status) => ({ workspaceId, requestId: id, statusId: status.id, quantity: 0 })),
      )
      if (statuses.length) await tx.insert(requestStatuses).values(statuses).onConflictDoNothing().run()
    })
  }

  private async getCompletedUploadFrom(db: DatabaseExecutor, uploadId: string, ownerId: string) {
    return (
      (
        await db
          .select({ id: uploadSessions.completedRequestId })
          .from(uploadSessions)
          .where(
            and(
              eq(uploadSessions.workspaceId, await this.workspace()),
              eq(uploadSessions.id, uploadId),
              eq(uploadSessions.ownerId, ownerId),
            ),
          )
          .get()
      )?.id ?? undefined
    )
  }

  private async getSettingFrom<T>(db: DatabaseExecutor, key: string): Promise<T | undefined> {
    const row = await db
      .select({ value: settings.valueJson })
      .from(settings)
      .where(and(eq(settings.workspaceId, await this.workspace()), eq(settings.key, key)))
      .get()
    return row ? (JSON.parse(row.value) as T) : undefined
  }

  private async setSettingWith(db: DatabaseExecutor, key: string, value: unknown) {
    const values = { workspaceId: await this.workspace(), key, valueJson: JSON.stringify(value), updatedAt: Date.now() }
    await db
      .insert(settings)
      .values(values)
      .onConflictDoUpdate({ target: [settings.workspaceId, settings.key], set: values })
      .run()
  }

  private async setSettingsWith(db: DatabaseExecutor, values: Record<string, unknown>, deleteKeys: string[]) {
    for (const [key, value] of Object.entries(values)) await this.setSettingWith(db, key, value)
    if (deleteKeys.length === 0) return
    await db
      .delete(settings)
      .where(and(eq(settings.workspaceId, await this.workspace()), inArray(settings.key, deleteKeys)))
      .run()
  }

  /**
   * Logs a change after the print's latest logged one, so its rows sort in the order they were written: a move whose
   * time was read before a concurrent move committed, or a second change in the same millisecond, lands just after.
   */
  private async logCopyStageChange(db: DatabaseExecutor, change: CopyStageChange) {
    const workspaceId = await this.workspace()
    const latest = await db
      .select({ at: sql<number | null>`max(${copyStageChanges.changedAt})`.mapWith(Number) })
      .from(copyStageChanges)
      .where(and(eq(copyStageChanges.workspaceId, workspaceId), eq(copyStageChanges.requestId, change.requestId)))
      .get()
    await db
      .insert(copyStageChanges)
      .values({
        id: crypto.randomUUID(),
        workspaceId,
        requestId: change.requestId,
        fromStatus: change.from ?? null,
        toStatus: change.to ?? null,
        copies: change.copies,
        changedAt: latest?.at !== undefined && change.at <= latest.at ? latest.at + 1 : change.at,
      })
      .run()
  }

  /**
   * Moves a print's copy counts between stages, leaving tag assignments to the caller, and fails with 409 when the
   * source stage no longer holds `fromQuantity` copies, the count the caller's checks read.
   */
  private async moveCopiesWith(db: DatabaseExecutor, input: CopyMove, fromQuantity: number) {
    const workspaceId = await this.workspace()
    const from = await db
      .select({ sortOrder: requestStatuses.sortOrder })
      .from(requestStatuses)
      .where(
        and(
          eq(requestStatuses.workspaceId, workspaceId),
          eq(requestStatuses.requestId, input.id),
          eq(requestStatuses.statusId, input.from),
        ),
      )
      .get()
    if (!from) throw new Error('invalid move')
    if (fromQuantity < input.count) throw new Response('invalid move', { status: 409 })
    const target = await db
      .select({ quantity: requestStatuses.quantity })
      .from(requestStatuses)
      .where(
        and(eq(requestStatuses.workspaceId, workspaceId), eq(requestStatuses.requestId, input.id), eq(requestStatuses.statusId, input.to)),
      )
      .get()
    if (!target) throw new Error('invalid target status')
    const movedAt = input.movedAt ?? Date.now()
    const source = await db
      .update(requestStatuses)
      .set({
        quantity: sql`${requestStatuses.quantity} - ${input.count}`,
        completedAt:
          input.from === 'done'
            ? sql`CASE WHEN ${requestStatuses.quantity} = ${input.count} THEN NULL ELSE ${requestStatuses.completedAt} END`
            : requestStatuses.completedAt,
      })
      .where(
        and(
          eq(requestStatuses.workspaceId, workspaceId),
          eq(requestStatuses.requestId, input.id),
          eq(requestStatuses.statusId, input.from),
          eq(requestStatuses.quantity, fromQuantity),
        ),
      )
      .run()
    if (source.changes !== 1) throw new Response('invalid move', { status: 409 })
    await db
      .update(requestStatuses)
      .set({
        quantity: sql`${requestStatuses.quantity} + ${input.count}`,
        sortOrder: sql`CASE WHEN ${requestStatuses.quantity} = 0 THEN ${from.sortOrder} ELSE ${requestStatuses.sortOrder} END`,
        completedAt: input.to === 'done' ? movedAt : requestStatuses.completedAt,
      })
      .where(
        and(eq(requestStatuses.workspaceId, workspaceId), eq(requestStatuses.requestId, input.id), eq(requestStatuses.statusId, input.to)),
      )
      .run()
    await this.logCopyStageChange(db, { requestId: input.id, from: input.from, to: input.to, copies: input.count, at: movedAt })
    await db
      .update(requests)
      .set({ ...(input.filePath ? { filePath: input.filePath } : {}), updatedAt: Date.now() })
      .where(and(eq(requests.workspaceId, await this.workspace()), eq(requests.id, input.id)))
      .run()
    await this.recordWebhookEvents(db, ['copies.moved', 'copies.ready'], async () => {
      const request = await this.getRequestFrom(db, input.id)
      return request ? copyMoveEvents(request, input) : []
    })
  }

  private async recordRequestEvent(db: DatabaseExecutor, type: 'request.created' | 'request.updated' | 'request.archived', id: string) {
    await this.recordWebhookEvents(db, [type], async () => {
      const request = await this.getRequestFrom(db, id)
      return request ? [requestEvent(type, request)] : []
    })
  }

  /**
   * Writes events to the webhook outbox with a pending delivery for each enabled endpoint that wants them, in the
   * caller's transaction, so a change and its events commit together. Builds nothing when no endpoint wants any of `types`.
   */
  private async recordWebhookEvents(db: DatabaseExecutor, types: readonly WebhookEventType[], events: () => Promise<WebhookEventData[]>) {
    const workspaceId = await this.workspace()
    const endpoints = (
      await db
        .select({ id: webhookEndpoints.id, eventsJson: webhookEndpoints.eventsJson })
        .from(webhookEndpoints)
        .where(and(eq(webhookEndpoints.workspaceId, workspaceId), eq(webhookEndpoints.enabled, true)))
        .all()
    ).map((endpoint) => ({ id: endpoint.id, events: webhookEndpointEvents(endpoint.eventsJson) }))
    if (!endpoints.some((endpoint) => types.some((type) => endpoint.events.includes(type)))) return
    const now = Date.now()
    for (const event of await events()) {
      const subscribers = endpoints.filter((endpoint) => endpoint.events.includes(event.type))
      if (subscribers.length === 0) continue
      const eventId = crypto.randomUUID()
      await db
        .insert(webhookOutbox)
        .values({ workspaceId, id: eventId, type: event.type, payloadJson: JSON.stringify(event.data), createdAt: now })
        .run()
      await db
        .insert(webhookDeliveries)
        .values(
          subscribers.map((endpoint) => ({
            workspaceId,
            id: crypto.randomUUID(),
            endpointId: endpoint.id,
            eventId,
            status: 'pending' as const,
            attempts: 0,
            nextAttemptAt: now,
            createdAt: now,
          })),
        )
        .run()
    }
  }
}

function copyCount(inputs: { count: number }[]) {
  return inputs.reduce((sum, input) => sum + input.count, 0)
}

function uniqueBy<T>(items: T[], key: (item: T) => string) {
  return [...new Map(items.map((item) => [key(item), item])).values()]
}

/** A print's optional fields as columns, null where it has none, so an update clears what it no longer has. */
function printJobRow(job: PrintJobChanges) {
  return {
    printerId: job.printerId ?? null,
    fileName: job.fileName ?? null,
    minutes: job.minutes ?? null,
    grams: job.grams ?? null,
    filamentDetails: job.filamentDetails ?? null,
    filamentUsage: job.filamentUsage ? JSON.stringify(job.filamentUsage) : null,
    slicedPlate: job.slicedPlate ? JSON.stringify(job.slicedPlate) : null,
    skips: job.skips ? JSON.stringify(job.skips) : null,
    reason: job.reason ?? null,
    progress: job.progress ?? null,
    archiveId: job.archiveId ?? null,
    runId: job.runId ?? null,
    plateId: job.plateId ?? null,
    personal: job.personal ?? false,
    transactionId: job.transactionId ?? null,
    startedAt: job.startedAt ?? null,
    endedAt: job.endedAt ?? null,
  }
}
