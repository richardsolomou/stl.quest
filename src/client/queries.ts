import { queryOptions, type QueryClient } from '@tanstack/react-query'
import type { PublicQuoteRequest } from '../core/requestForm'
import { SLICER_QUOTE_POLL_MS } from '../core/slicerQuotes'
import {
  getBoardSettings,
  getEstimateCalibration,
  getRequestSlicerEstimate,
  getSlicerEstimateReport,
  getPriceCalculatorSettings,
  getPublicModel,
  getPublicRequestForm,
  quotePublicRequest,
  getRequestFormSettings,
  getRequestFormCaptcha,
  getConsumables,
  getEquipment,
  getInventoryReferences,
  getRequestReferences,
  getRequestStoreOrder,
  getAuthCapabilities,
  getAccountDeletionPreview,
  getAccountMethods,
  getAdminAccount,
  getAdminWorkspace,
  getPlanOverview,
  getDiagnostics,
  getEmailBranding,
  getIntegrationSettings,
  getStorageSettings,
  getStorageMigration,
  getSystemDiagnostics,
  getCloudConnections,
  getTelemetrySettings,
  listInvites,
  listAccounts,
  listAdminWorkspaces,
  listRequests,
  listPeople,
  listUsers,
  getPrinters,
  getReleaseUpdate,
  getOnboardingProgress,
  getNotificationPreferences,
  sessionInfo,
  listUsage,
  getStockLevels,
  getApiTokens,
  getSpoolman,
  getWebhookDeliveries,
  getWebhookEndpoints,
  getPendingOrders,
  getPrinterLifetimes,
  getStores,
  getQuotingPresets,
  getStoreConnections,
  getPrintJobs,
  getUsagePrefills,
  getUsageBackfillPreview,
  getChargedPrints,
  getProductionReport,
  getPlates,
  trackedRequest,
} from '../server/fns'
import { API_TOKEN_USE_RESOLUTION_MS } from '../core/apiTokens'
import type { ElectricityPricePreset } from '../core/electricityPresets'
import type { InventoryKind } from '../core/inventory'
import type { FilamentPreset } from '../core/filamentPresets'
import type { PartPreset } from '../core/partPresets'
import { estimatePending } from '../core/printEstimates'
import type { ResinPreset } from '../core/resinPresets'
import type { SupplyPreset } from '../core/supplyPresets'
import type { PublicRequestQueryResult, RequestFilters } from '../core/types'
import { MAX_USAGE_LIST, type UsageEvent, type UsageFilters } from '../core/usage'
import type { SettingsSection } from './settingsSections'

export type RequestQuerySnapshot = [readonly unknown[], PublicRequestQueryResult | undefined]

export async function removeRequestFromQueries(queryClient: QueryClient, workspaceSlug: string, requestId: string) {
  const queryKey = ['requests', workspaceSlug]
  await queryClient.cancelQueries({ queryKey })
  const snapshots = queryClient.getQueriesData<PublicRequestQueryResult>({ queryKey })
  queryClient.setQueriesData<PublicRequestQueryResult>({ queryKey }, (result) => {
    if (!result) return result
    return {
      ...result,
      requests: result.requests.filter((request) => request.id !== requestId),
      groups: result.groups.map((group) => ({ ...group, items: group.items.filter((item) => item.requestId !== requestId) })),
    }
  })
  return snapshots
}

export function restoreRequestQueries(queryClient: QueryClient, snapshots: RequestQuerySnapshot[]) {
  for (const [queryKey, result] of snapshots) queryClient.setQueryData(queryKey, result)
}

export const sessionQuery = (workspaceSlug?: string) =>
  queryOptions({ queryKey: ['session', workspaceSlug], queryFn: () => sessionInfo({ data: { workspaceSlug } }) })

export async function preloadSessionQueries(queryClient: QueryClient) {
  const session = await queryClient.ensureQueryData(sessionQuery())
  if (session.identity?.workspaceSlug) queryClient.setQueryData(sessionQuery(session.identity.workspaceSlug).queryKey, session)
  return session
}

export const accountMethodsQuery = () => queryOptions({ queryKey: ['account-methods'], queryFn: () => getAccountMethods() })

export const accountDeletionPreviewQuery = () =>
  queryOptions({ queryKey: ['account-deletion-preview'], queryFn: () => getAccountDeletionPreview() })

export const authCapabilitiesQuery = () => queryOptions({ queryKey: ['auth-capabilities'], queryFn: () => getAuthCapabilities() })

export const planOverviewQuery = () => queryOptions({ queryKey: ['plan-overview'], queryFn: () => getPlanOverview() })
export const requestsQuery = (workspaceSlug: string, filters: RequestFilters = {}) =>
  queryOptions({
    queryKey: ['requests', workspaceSlug, filters],
    queryFn: () => listRequests({ data: { ...filters, workspaceSlug } }),
    placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === workspaceSlug ? previousData : undefined),
  })
const TRACKING_REFRESH_MS = 30_000
// Realtime normally reports the finished estimate, but a proxy that drops the WebSocket would leave the board's cards pending for good.
export const pendingEstimateRefetchInterval = (query: { state: { data?: PublicRequestQueryResult } }) =>
  query.state.data?.requests.some(estimatePending) ? 5_000 : false
/**
 * A request's public tracking page; null once its link is wrong or replaced. Whoever holds the link has no realtime
 * connection, so the page refetches on a timer while it is open and whenever they come back to it.
 */
export const trackedRequestQuery = (token: string) =>
  queryOptions({
    queryKey: ['tracked-request', token],
    queryFn: () => trackedRequest({ data: { token } }),
    refetchInterval: TRACKING_REFRESH_MS,
    refetchOnWindowFocus: 'always',
  })

export const peopleQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['people', workspaceSlug], queryFn: () => listPeople({ data: { workspaceSlug } }) })
export const usersQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['users', workspaceSlug], queryFn: () => listUsers({ data: { workspaceSlug } }) })
export const accountsQuery = () => queryOptions({ queryKey: ['accounts'], queryFn: () => listAccounts() })
export const adminWorkspacesQuery = () => queryOptions({ queryKey: ['admin-workspaces'], queryFn: () => listAdminWorkspaces() })
export const adminWorkspaceQuery = (id: string) =>
  queryOptions({ queryKey: ['admin-workspace', id], queryFn: () => getAdminWorkspace({ data: { id } }) })
export const adminAccountQuery = (id: string) =>
  queryOptions({ queryKey: ['admin-account', id], queryFn: () => getAdminAccount({ data: { id } }) })
export const releaseUpdateQuery = (enabled: boolean) =>
  queryOptions({
    queryKey: ['release-update'],
    queryFn: () => getReleaseUpdate(),
    enabled,
    retry: false,
    staleTime: 12 * 60 * 60 * 1000,
  })
export const invitesQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['invites', workspaceSlug], queryFn: () => listInvites({ data: { workspaceSlug } }) })
export const storageQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['storage', workspaceSlug], queryFn: () => getStorageSettings({ data: { workspaceSlug } }) })
export const cloudConnectionsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['cloud-connections', workspaceSlug], queryFn: () => getCloudConnections({ data: { workspaceSlug } }) })
export const storageMigrationQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['storage-migration', workspaceSlug],
    queryFn: () => getStorageMigration({ data: { workspaceSlug } }),
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 1_000 : false),
  })
export const telemetryQuery = () => queryOptions({ queryKey: ['telemetry'], queryFn: () => getTelemetrySettings() })
export const onboardingQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['onboarding', workspaceSlug], queryFn: () => getOnboardingProgress() })
export const notificationPreferencesQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['notification-preferences', workspaceSlug],
    queryFn: () => getNotificationPreferences({ data: { workspaceSlug } }),
  })
export const emailBrandingQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['email-branding', workspaceSlug], queryFn: () => getEmailBranding({ data: { workspaceSlug } }) })
export const boardQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['board-settings', workspaceSlug], queryFn: () => getBoardSettings({ data: { workspaceSlug } }) })
export const consumablesQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['consumables', workspaceSlug], queryFn: () => getConsumables({ data: { workspaceSlug } }) })
export const equipmentQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['equipment', workspaceSlug], queryFn: () => getEquipment({ data: { workspaceSlug } }) })
export const storesQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['stores', workspaceSlug], queryFn: () => getStores({ data: { workspaceSlug } }) })
export const quotingPresetsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['quoting-presets', workspaceSlug], queryFn: () => getQuotingPresets({ data: { workspaceSlug } }) })
export const inventoryReferencesQuery = (workspaceSlug: string, inventory: InventoryKind, id: string) =>
  queryOptions({
    queryKey: ['inventoryReferences', workspaceSlug, inventory, id],
    queryFn: () => getInventoryReferences({ data: { workspaceSlug, inventory, id } }),
  })
/** Sorted, so the same requests share one entry whatever order the selection lists them in. */
export const requestReferencesQuery = (workspaceSlug: string, ids: string[]) =>
  queryOptions({
    queryKey: ['requestReferences', workspaceSlug, [...ids].sort()],
    queryFn: () => getRequestReferences({ data: { workspaceSlug, ids } }),
  })
export const requestStoreOrderQuery = (workspaceSlug: string, id: string) =>
  queryOptions({
    queryKey: ['requestStoreOrder', workspaceSlug, id],
    queryFn: () => getRequestStoreOrder({ data: { workspaceSlug, id } }),
  })
export const usageQuery = (workspaceSlug: string, filters: UsageFilters = {}) =>
  queryOptions({ queryKey: ['usage', workspaceSlug, filters], queryFn: () => listUsage({ data: { ...filters, workspaceSlug } }) })
/** Every live event in a period, read a page at a time because one list is capped; a page overlaps the last by its oldest moment. */
export const usagePeriodQuery = (workspaceSlug: string, period: { from: number; to: number }) =>
  queryOptions({
    queryKey: ['usage', workspaceSlug, 'period', period],
    queryFn: async () => {
      const events = new Map<string, UsageEvent>()
      for (let to = period.to; ;) {
        const page = (await listUsage({ data: { workspaceSlug, from: period.from, to } })).events
        const before = events.size
        for (const event of page) events.set(event.id, event)
        const oldest = page.at(-1)
        if (page.length < MAX_USAGE_LIST || !oldest || events.size === before) return { events: [...events.values()] }
        to = oldest.createdAt + 1
      }
    },
    placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === workspaceSlug ? previousData : undefined),
  })
export const stockQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['stock', workspaceSlug], queryFn: () => getStockLevels({ data: { workspaceSlug } }) })
export const printerLifetimesQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['printer-lifetimes', workspaceSlug], queryFn: () => getPrinterLifetimes({ data: { workspaceSlug } }) })
export const pendingOrdersQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['pending-orders', workspaceSlug], queryFn: () => getPendingOrders({ data: { workspaceSlug } }) })
export const apiTokensQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['apiTokens', workspaceSlug], queryFn: () => getApiTokens({ data: { workspaceSlug } }) })
export type ApiTokensView = Awaited<ReturnType<typeof getApiTokens>>
/**
 * The API tokens, read again each time a token's last use can move while a view shows whether a slicer worker is
 * connected: a worker's calls update it without a workspace event, so realtime alone would leave the view stale.
 */
export const slicerWorkerTokensQuery = (workspaceSlug: string) =>
  queryOptions({ ...apiTokensQuery(workspaceSlug), refetchInterval: API_TOKEN_USE_RESOLUTION_MS })
export const spoolmanQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['spoolman', workspaceSlug], queryFn: () => getSpoolman({ data: { workspaceSlug } }) })
export type SpoolmanView = Awaited<ReturnType<typeof getSpoolman>>
export const storeConnectionsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['store-connections', workspaceSlug], queryFn: () => getStoreConnections({ data: { workspaceSlug } }) })
export type StoreConnectionsView = Awaited<ReturnType<typeof getStoreConnections>>
export const webhookEndpointsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['webhooks', workspaceSlug], queryFn: () => getWebhookEndpoints({ data: { workspaceSlug } }) })
/**
 * An endpoint's delivery log. While the endpoint is on and a delivery waits on its next attempt, it refreshes on its own
 * to show how it went; an endpoint that is off sends nothing, so there is nothing to wait for.
 */
export const webhookDeliveriesQuery = (workspaceSlug: string, endpointId: string, endpointEnabled: boolean) =>
  queryOptions({
    queryKey: ['webhooks', workspaceSlug, 'deliveries', endpointId],
    queryFn: () => getWebhookDeliveries({ data: { workspaceSlug, id: endpointId } }),
    refetchInterval: (query) => (endpointEnabled && query.state.data?.some(({ status }) => status === 'pending') ? 5_000 : false),
  })
export type WebhookDeliveryView = Awaited<ReturnType<typeof getWebhookDeliveries>>[number]
export const usagePrefillsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['usage-prefills', workspaceSlug], queryFn: () => getUsagePrefills({ data: { workspaceSlug } }) })
export const platesQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['plates', workspaceSlug], queryFn: () => getPlates({ data: { workspaceSlug } }) })
export type PlateView = Awaited<ReturnType<typeof getPlates>>['plates'][number]
export const printJobsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['print-jobs', workspaceSlug], queryFn: () => getPrintJobs({ data: { workspaceSlug } }) })
export type PrintJobView = Awaited<ReturnType<typeof getPrintJobs>>['jobs'][number]
export const chargedPrintsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['usage', workspaceSlug, 'charged'], queryFn: () => getChargedPrints({ data: { workspaceSlug } }) })
export const productionReportQuery = (workspaceSlug: string, period: { from: number; to: number }) =>
  queryOptions({
    queryKey: ['production-report', workspaceSlug, period],
    queryFn: () => getProductionReport({ data: { workspaceSlug, ...period } }),
    placeholderData: (previousData, previousQuery) => (previousQuery?.queryKey[1] === workspaceSlug ? previousData : undefined),
  })
export const usageBackfillQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['usage-backfill', workspaceSlug], queryFn: () => getUsageBackfillPreview({ data: { workspaceSlug } }) })

export const priceCalculatorSettingsQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['price-calculator-settings', workspaceSlug],
    queryFn: () => getPriceCalculatorSettings({ data: { workspaceSlug } }),
  })
export const requestFormSettingsQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['request-form-settings', workspaceSlug], queryFn: () => getRequestFormSettings({ data: { workspaceSlug } }) })
/** The site key of the form's Turnstile check, or null without one; the secret key never leaves the server. */
export const requestFormCaptchaQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['request-form-captcha', workspaceSlug], queryFn: () => getRequestFormCaptcha({ data: { workspaceSlug } }) })
/** The signed-out request form of the workspace whose slug is in its link, which the visitor need not belong to. */
export const publicRequestFormQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['public-request-form', workspaceSlug], queryFn: () => getPublicRequestForm({ data: { workspaceSlug } }) })
export type PublicRequestFormView = NonNullable<Awaited<ReturnType<typeof getPublicRequestForm>>>
/** The visitor's upload to the public form as the server measured it. */
export const publicModelQuery = (workspaceSlug: string, uploadId: string) =>
  queryOptions({
    queryKey: ['public-model', workspaceSlug, uploadId],
    queryFn: () => getPublicModel({ data: { workspaceSlug, uploadId } }),
    staleTime: Infinity,
    retry: false,
  })
export const publicQuoteQuery = (workspaceSlug: string, input: PublicQuoteRequest) =>
  queryOptions({
    queryKey: ['public-quote', workspaceSlug, input],
    queryFn: () => quotePublicRequest({ data: { workspaceSlug, ...input } }),
    // Each ask counts against the visitor's limit, so the same model and choices are priced once a visit; a refusal is
    // asked again once the limit's window has passed, and a quote still waiting on the slicer worker every few seconds.
    staleTime: (query) => (query.state.data?.status === 'rate-limited' || query.state.data?.status === 'estimating' ? 0 : Infinity),
    refetchInterval: (query) => {
      const data = query.state.data
      if (data?.status === 'rate-limited') return data.retryAfterSeconds * 1000
      return data?.status === 'estimating' ? SLICER_QUOTE_POLL_MS : false
    },
    retry: false,
  })
export const slicerEstimateReportQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['slicer-estimate-report', workspaceSlug],
    queryFn: () => getSlicerEstimateReport({ data: { workspaceSlug } }),
  })
// A claim and a lease running out publish no workspace event, so an open request reads its estimate again while it waits.
export const slicerEstimateRefetchInterval = (query: { state: { data?: { status: string } | null } }) =>
  query.state.data?.status === 'waiting' || query.state.data?.status === 'slicing' ? API_TOKEN_USE_RESOLUTION_MS : false
export const requestSlicerEstimateQuery = (workspaceSlug: string, id: string) =>
  queryOptions({
    queryKey: ['request-slicer-estimate', workspaceSlug, id],
    queryFn: () => getRequestSlicerEstimate({ data: { workspaceSlug, id } }),
    refetchInterval: slicerEstimateRefetchInterval,
  })
export const estimateCalibrationQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['estimate-calibration', workspaceSlug],
    queryFn: () => getEstimateCalibration({ data: { workspaceSlug } }),
  })
export const diagnosticsQuery = (workspaceSlug: string) =>
  queryOptions({
    queryKey: ['diagnostics', workspaceSlug],
    queryFn: () => getDiagnostics({ data: { workspaceSlug } }),
    refetchInterval: (query) => {
      const jobs = query.state.data?.backgroundJobs ?? []
      return jobs.some((job) => job.status === 'pending' || job.status === 'running') ? 2_000 : 30_000
    },
  })
export const systemDiagnosticsQuery = () =>
  queryOptions({ queryKey: ['system-diagnostics'], queryFn: () => getSystemDiagnostics(), refetchInterval: 30_000 })
export const integrationsQuery = () => queryOptions({ queryKey: ['integrations'], queryFn: () => getIntegrationSettings() })
type Catalogues = {
  electricity: ElectricityPricePreset[]
  filaments: FilamentPreset[]
  parts: PartPreset[]
  resins: ResinPreset[]
  supplies: SupplyPreset[]
}
/** Gives each preset the product photo its catalogue's `images.json` records for it. */
function withImages<Preset extends { id: string }>(presets: Preset[], images: { presetId: string; src: string }[]) {
  const sources = new Map(images.map(({ presetId, src }) => [presetId, src]))
  return presets.map((preset) => {
    const src = sources.get(preset.id)
    return src ? { ...preset, image: { src } } : preset
  })
}
// Each catalogue is its own chunk, fetched the first time something shows it, so pages that never do stay small.
const catalogues: { [Name in keyof Catalogues]: () => Promise<Catalogues[Name]> } = {
  electricity: () => import('../../catalogs/electricity/catalog.generated.json').then(({ default: catalogue }) => catalogue.presets),
  filaments: () =>
    import('../../catalogs/filaments/catalog.generated.json').then(({ default: catalogue }) => catalogue.presets as FilamentPreset[]),
  parts: () =>
    Promise.all([import('../../catalogs/parts/catalog.json'), import('../../catalogs/parts/images.json')]).then(
      ([{ default: catalogue }, { default: images }]) => withImages(catalogue.presets as PartPreset[], images.images),
    ),
  resins: () =>
    Promise.all([import('../../catalogs/resins/catalog.generated.json'), import('../../catalogs/resins/images.json')]).then(
      ([{ default: catalogue }, { default: images }]) => withImages(catalogue.presets as ResinPreset[], images.images),
    ),
  supplies: () =>
    Promise.all([import('../../catalogs/supplies/catalog.json'), import('../../catalogs/supplies/images.json')]).then(
      ([{ default: catalogue }, { default: images }]) => withImages(catalogue.presets as SupplyPreset[], images.images),
    ),
}
export const catalogueQuery = <Name extends keyof Catalogues>(name: Name) =>
  queryOptions({ queryKey: ['catalogue', name], queryFn: (): Promise<Catalogues[Name]> => catalogues[name](), staleTime: Infinity })
export const printersQuery = (workspaceSlug: string) =>
  queryOptions({ queryKey: ['printers', workspaceSlug], queryFn: () => getPrinters({ data: { workspaceSlug } }) })

/** Loads the workspace data a settings section opens with, so a direct visit renders it on the server instead of fetching after hydration. */
function prefetchSettingsSection(queryClient: QueryClient, section: SettingsSection, workspaceSlug: string, usageTracking: boolean) {
  const prefetch = queryClient.prefetchQuery.bind(queryClient)
  switch (section) {
    case 'board':
      return [prefetch(boardQuery(workspaceSlug))]
    case 'printers':
      return [prefetch(printersQuery(workspaceSlug)), prefetch(priceCalculatorSettingsQuery(workspaceSlug))]
    case 'equipment':
      return [prefetch(equipmentQuery(workspaceSlug)), prefetch(consumablesQuery(workspaceSlug))]
    case 'consumables':
      return [
        prefetch(consumablesQuery(workspaceSlug)),
        prefetch(printersQuery(workspaceSlug)),
        prefetch(priceCalculatorSettingsQuery(workspaceSlug)),
        prefetch(storesQuery(workspaceSlug)),
        ...(usageTracking ? [prefetch(stockQuery(workspaceSlug)), prefetch(pendingOrdersQuery(workspaceSlug))] : []),
      ]
    case 'pricing':
      return [prefetch(priceCalculatorSettingsQuery(workspaceSlug)), prefetch(estimateCalibrationQuery(workspaceSlug))]
    case 'slicer-estimates':
      return [
        prefetch(quotingPresetsQuery(workspaceSlug)),
        prefetch(slicerEstimateReportQuery(workspaceSlug)),
        prefetch(printersQuery(workspaceSlug)),
        prefetch(apiTokensQuery(workspaceSlug)),
      ]
    case 'request-form':
      return [prefetch(requestFormSettingsQuery(workspaceSlug)), prefetch(requestFormCaptchaQuery(workspaceSlug))]
    case 'users':
      return [prefetch(usersQuery(workspaceSlug)), prefetch(invitesQuery(workspaceSlug))]
    case 'notifications':
    case 'email':
      return [prefetch(emailBrandingQuery(workspaceSlug))]
    case 'storage':
      return [
        prefetch(storageQuery(workspaceSlug)),
        prefetch(storageMigrationQuery(workspaceSlug)),
        prefetch(cloudConnectionsQuery(workspaceSlug)),
      ]
    case 'spoolman':
      return [prefetch(spoolmanQuery(workspaceSlug)), prefetch(consumablesQuery(workspaceSlug))]
    case 'online-stores':
      return [prefetch(storeConnectionsQuery(workspaceSlug)), prefetch(consumablesQuery(workspaceSlug))]
    case 'api':
      return [prefetch(apiTokensQuery(workspaceSlug))]
    case 'bambuddy':
      return [
        prefetch(spoolmanQuery(workspaceSlug)),
        ...(usageTracking ? [prefetch(printJobsQuery(workspaceSlug)), prefetch(platesQuery(workspaceSlug))] : []),
      ]
    case 'webhooks':
      return [prefetch(webhookEndpointsQuery(workspaceSlug))]
  }
}

/**
 * Only admins see workspace settings, so loading them for anyone else would only collect authorization errors. The server
 * waits so the section renders with its data; the browser does not, so switching sections is immediate and the pane's
 * own query joins the fetch already in flight instead of repeating it.
 */
export async function preloadSettingsSection(queryClient: QueryClient, section: SettingsSection) {
  const session = await queryClient.ensureQueryData(sessionQuery())
  const workspaceSlug = session.identity?.workspaceSlug
  if (session.identity?.role !== 'admin' || !workspaceSlug) return
  const prefetches = Promise.all(prefetchSettingsSection(queryClient, section, workspaceSlug, session.usageTracking))
  if (typeof document === 'undefined') await prefetches
}
