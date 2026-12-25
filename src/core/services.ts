import { EMAIL_LOGO_SETTING, type EmailLogo, emailLogoDataUrl } from './email'
import { isPrintType, printGroupColors } from './types'
import type {
  AssignableWorkspaceRole,
  CopyMove,
  AttachOperation,
  AppEvent,
  AssetGenerationJob,
  AssetStore,
  BoardConfig,
  CopyTagEdit,
  DeleteOperation,
  EstimateJobState,
  EstimateOutcome,
  EventBus,
  Identity,
  NewPrintRequest,
  Notifier,
  OperationPayload,
  PendingOperation,
  PrintGroup,
  PrintRequest,
  PrinterProfile,
  PrintType,
  PublicPrintRequest,
  PublicRequestQueryResult,
  Repository,
  RepeatOperation,
  CopyModelOperation,
  StoreConnectionRecord,
  RequestFilters,
  Telemetry,
  UploadOperation,
  GuestUploadOperation,
  UploadStore,
  UploadStagingArea,
} from './types'
import { recordOnboardingTask, type OnboardingTaskId } from './onboarding'
import { initialStatus, isReadyStatus, readyCopyCount, requestStarted, statusById } from './workflow'
import { requestContact, trackingStages, type RequestContact, type TrackedRequest } from './tracking'
import {
  STAGE_EMAIL_WINDOW_MS,
  STAGE_EMAILS_SETTING,
  stageEmailRecipient,
  stageEmailSettings,
  stageEmailsForMoves,
  type StageEmail,
} from './stageEmails'
import { requesterColumns, requesterNeedsAdmin, storedRequester, type Requester } from './requester'
import { readyPrintsByRequester, type NotificationKind, type NotificationPreferences } from './notifications'
import {
  automaticallyAssignedPrinter,
  printerFitsModel,
  printerProfileChanges,
  PRINTERS_SKIPPED_SETTING,
  printerValidationError,
} from './printers'
import { storedWorkspacePrintTypes } from './printTypes'
import { storedUsageTracking, USAGE_TRACKING_SETTING } from './usageTracking'
import { backfillSummary, usageBackfill, type UsageBackfillSummary } from './usageBackfill'
import {
  coveringPlateTransaction,
  isMeasured,
  matchSlicedObjects,
  MAX_PLATE_FILAMENTS,
  plateMaterialTotals,
  plateTotalsProblem,
  MAX_PLATE_OBJECTS,
  MAX_PLATE_PRINTS,
  PLATE_RETRY_STAGE,
  plateBrokenBy,
  plateMoves,
  plateStart,
  plateUsageDrafts,
  skippedCopyMoves,
  splitPlate,
  splitWithSkips,
  suggestedFilament,
  supersededByPlate,
  type Plate,
  type PlateCopies,
  type PlateItem,
  type PlateMaterialChoice,
  type PlateMeasured,
  type PlateRecordInput,
  type PlateRecording,
  type PlateTotals,
} from './plates'
import {
  continuedPrintJob,
  printerNamed,
  printerRunCounts,
  MAX_SLICED_FILES_WANTED,
  printFilaments,
  printJobLink,
  printSlicedPlate,
  printSpoolFilament,
  printSpoolMaterials,
  runItems,
  sameSkippedObjects,
  sameSpoolUsage,
  skippedPrints,
  slicedFileNote,
  slicedPrintInput,
  SLICED_FILE_WAIT_MS,
  skipsOutwaitedFile,
  wantsSlicedFile,
  type PrintJob,
  type PrintReport,
  type PrintSkips,
  type PrintSkipsReport,
  type PrintSpoolContext,
  type PrintUsageReport,
  type SkippedPrint,
} from './printJobs'
import { SlicedFileError, type SlicedPlate } from './slicedPlate'
import {
  MAX_REQUEST_NAME_LENGTH,
  MAX_BULK_CARDS,
  MAX_REQUEST_NOTES_LENGTH,
  QuantityEditRefused,
  requestAssetPaths,
  requestMeshPath,
  requestTag,
  validRequestQuantity,
  validRequestUpdate,
  validSourceUrl,
  type RequestUpdateFields,
  taggedFileName,
} from './request'
import { modelFormat, sourceImageKey } from './assetKeys'
import { imageContentType, MAX_COVER_BYTES } from './coverImage'
import { requestPrintEstimate, type MaterialEstimateSettings } from './printEstimates'
import {
  automaticEstimateFields,
  CALIBRATION_HISTORY_LIMIT,
  calibratedPrinters,
  calibrateEstimates,
  calibrationReport,
  heldOutPrintErrors,
  recordedPrints,
  type EstimateCalibration,
} from './estimateCalibration'
import { filamentDensity } from './filamentDensity'
import { consumablesOfKind, withConsumablePrice, type Consumable } from './consumables'
import { requestMaterial, validateRequestMaterial } from './requestMaterial'
import type { ParsedOrder } from './orders/orderEmail'
import type { OrderRestockInput } from './orders/orderRestock'
import { pendingOrderCutoff } from './orders/pendingOrders'
import { samePricedColours, withSharedFilamentPrice } from './filamentPresets'
import type { EquipmentItem } from './equipment'
import { activeItems, INVENTORY_LIMITS, type InventoryItems, type InventoryKind } from './inventory'
import { dailyUse, USAGE_RATE_DAYS } from './shopping'
import { landedConsumables, movedToStore, pricedStoreItems, type ShippingTakenOut, type Store } from './stores'
import { canDeleteInventoryItem, deletedItemKind } from './inventoryDeletion'
import { quotingPresetDigest, type QuotingPreset, type SlicerEngine } from './quotingPresets'
import {
  ESTIMATE_LEASE_MS,
  estimateIsCurrent,
  estimateTarget,
  nextEstimateClaim,
  presetEstimateReports,
  requestSlicerEstimate,
  type EstimateFailure,
  type EstimateJob,
  type EstimateResult,
} from './slicerEstimates'
import {
  guestClaimId,
  guestEstimateFormat,
  nextGuestEstimateClaim,
  publicQuoteEstimate,
  publicQuoteGate,
  publicQuotePreset,
  SLICER_QUOTES_SETTING,
  SLICER_QUOTE_WAIT_MS,
  storedSlicerQuoteSettings,
  guestEstimateIsCurrent,
  type GuestEstimate,
  type PublicQuoteEstimate,
  type SlicerQuoteSettings,
  type WorkerClaim,
} from './slicerQuotes'
import {
  MAX_WEBHOOK_ENDPOINTS,
  WEBHOOK_DELIVERY_LOG_LIMIT,
  webhookEventSelection,
  webhookTestData,
  type NewWebhookEndpoint,
  type WebhookEndpoint,
  type WebhookEventType,
} from './webhooks'
import { printerLifetimes } from './maintenance'
import {
  DEFAULT_PRICE_CALCULATOR_SETTINGS,
  PRICE_CALCULATOR_SETTING,
  TYPICAL_RESIN_DENSITY_GRAMS_PER_ML,
  type PriceCalculatorSettings,
} from './priceCalculator'
import {
  consumed,
  MAX_USAGE_LIST,
  stepUsageDrafts,
  stockLevels,
  usagePrefills,
  type StepUsageInput,
  type StockMovementInput,
  type UsageDraft,
  type UsageEvent,
  type UsageFilters,
} from './usage'
import { printGroupCohortKey, printGroupNameTaken, validPrintGroupName } from './printGroups'
import { copyValue, previousPeriod, productionReport, type ReportInput, type ValuePricing } from './report'
import type { SpendPeriod } from './spend'
import { autoArchiveDue } from './autoArchive'
import { normalizeBoardConfig, withMemberRequestVisibility } from './visibility'
import { messagesFor, type Messages } from './i18n'
import {
  matchSpoolmanFilaments,
  MAX_SPOOLMAN_SPOOLS,
  spoolmanFilaments,
  spoolmanStock,
  type SpoolmanChange,
  type SpoolmanMatch,
} from './spoolman'
import { SPOOLMAN_CATALOGUE } from './spoolmanCatalogue'
import {
  lineMaterial,
  lineRequest,
  MAX_STORE_CONNECTIONS,
  storeOrderUrl,
  type StoreOrder,
  type StoreOrderLine,
  type StoreProductLink,
  type StoreProvider,
} from './storeOrders'
import { ModelCopyHold, STALE_MODEL_COPY_MS } from './modelCopyHold'
import { apiTokenName, MAX_API_TOKENS, type ApiTokenScope } from './apiTokens'
import {
  openRequestForm,
  PUBLIC_UPLOAD_LIMITS,
  publicRequestName,
  quotePublicRequest,
  REQUEST_FORM_SETTING,
  requestFormMaterials,
  storedRequestFormSettings,
  validRequestFormSettings,
  type GuestUploadMeasurement,
  type PublicModel,
  type PublicQuoteRequest,
  type PublicSubmission,
  type QuoteInput,
  type StagedGuestUpload,
  type RequestFormSettings,
  type StoredQuote,
} from './requestForm'
import { quotePrint, type PrintQuote } from './printQuote'
import {
  MAX_SPOOLMAN_RESTOCKS,
  restockFilament,
  SPOOLMAN_RESTOCK_BATCH,
  type SpoolmanRestock,
  type SpoolmanRestockResult,
} from './spoolmanRestocks'

export type NewRequestInput = Omit<NewPrintRequest, 'ownerUserId' | 'contact'> & {
  fileName: string
  filePath: string
  requester?: Requester
}
export type NewUploadedRequestInput = Omit<
  NewPrintRequest,
  'ownerUserId' | 'contact' | 'filePath' | 'previewPath' | 'meshPath' | 'thumbnailPath'
> & {
  fileName: string
  requester?: Requester
}
export type NewLinkedRequestInput = Pick<
  NewPrintRequest,
  | 'name'
  | 'quantity'
  | 'notes'
  | 'sourceUrl'
  | 'sourceImageUrl'
  | 'printerId'
  | 'requestedPrintType'
  | 'automaticPrinterAssignment'
  | 'materialId'
> & { sourceUrl: string; cover?: Uint8Array; requester?: Requester }
type CopyMoveInput = Pick<CopyMove, 'id' | 'from' | 'to' | 'count' | 'tagIds' | 'order'>
/** What a finished print's run printed: its plate's prints with any copies sent back, those skipped, and those sent back. */
type PrintRun = { items: PlateItem[]; skipped: SkippedPrint[]; returned?: PrintSkips['returned'] }

/** Each catalogue preset's material, which tells a library filament's type better than its name. */
const FILAMENT_PRESET_TYPES: ReadonlyMap<string, string> = new Map(
  Object.entries(SPOOLMAN_CATALOGUE.presets).map(([id, preset]) => [id, preset[1]]),
)

/** Runs work after the work it was given before it has settled. */
export type Serial = <T>(work: () => Promise<T>) => Promise<T>

/** Runs work one at a time in this process, each after the one before has settled. */
export function oneAtATime(): Serial {
  let last: Promise<unknown> = Promise.resolve()
  return (work) => {
    const run = last.then(() => work())
    last = run.catch(() => undefined)
    return run
  }
}

/** What every estimate reads beyond the print itself (see `STLQuestService.estimateBasis`). */
type EstimateBasis = { settings: PriceCalculatorSettings; consumables: Consumable[]; calibration: EstimateCalibration }

/** Request form settings added after the form shipped, which a settings tab opened before them saves without. */
type LaterRequestFormSetting = 'accentColor' | 'embedOrigins' | 'dailySubmissionLimit'

/** The service methods a slicer worker's identity may call: the estimate endpoints' own, and the call record. */
const ESTIMATE_WORKER_METHODS: ReadonlySet<string> = new Set([
  'claimEstimateWork',
  'claimEstimate',
  'estimateModel',
  'completeEstimate',
  'failEstimate',
  'claimGuestEstimate',
  'guestEstimateUpload',
  'completeGuestEstimate',
  'failGuestEstimate',
  'apiRequestCompleted',
] satisfies (keyof STLQuestService)[])
const AsyncFunction = (async () => undefined).constructor

function isEstimateWorker(value: unknown) {
  return typeof value === 'object' && value !== null && (value as Identity).estimateWorker === true
}

/** Refuses anyone but a slicer worker; outside the class, so the guard on its methods never wraps it. */
function requireEstimateWorker(identity: Identity, forbidden: string) {
  if (!identity.estimateWorker) throw new Response(forbidden, { status: 403 })
}

/** The stored files an operation reads, writes or moves. */
function operationPaths(payload: OperationPayload) {
  if (payload.kind === 'delete') return payload.assets.flatMap(({ originalPath, trashPath }) => [originalPath, trashPath])
  const replaced =
    payload.kind === 'attach' ? (payload.replaced ?? []).flatMap(({ originalPath, trashPath }) => [originalPath, trashPath]) : []
  return [payload.destinationPath, ...('sourcePath' in payload ? [payload.sourcePath] : []), ...replaced]
}

/** The latest run of each store model copy in this process, whichever of its services started it. */
const runningCopies = new Map<string, symbol>()

export class STLQuestService {
  constructor(
    private repository: Repository,
    private assets: AssetStore,
    private staging: UploadStagingArea,
    private events: EventBus,
    private telemetry: Telemetry,
    private uploads: UploadStore,
    private assertAssetsMutable: () => Promise<void> = async () => undefined,
    private notifier?: Notifier,
    /** Messages in the current request's language; English outside a request. */
    private messages: () => Messages = () => messagesFor(),
    /**
     * Runs the workspace's print reports one at a time: Bambuddy's end events, spools, sliced files and skips, and
     * prints linked by hand, so no recording of a print reads another's half-written state.
     */
    private printReports: Serial = oneAtATime(),
  ) {}

  private get text() {
    return this.messages().server
  }

  async removeWorkspaceMember(actor: Identity, userId: string) {
    if (!actor.superAdmin && actor.role !== 'admin') throw new Response(this.text.access.forbidden, { status: 403 })
    if (actor.id === userId) throw new Response(this.text.workspace.cannotRemoveSelf, { status: 409 })
    if (!(await this.repository.removeWorkspaceMember(userId))) return
    // Clear overrides so they cannot silently apply if this account rejoins.
    const board = normalizeBoardConfig(await this.repository.getSetting<Partial<BoardConfig>>('board'))
    if (board.memberVisibility[userId]) await this.repository.setSetting('board', withMemberRequestVisibility(board, userId, 'default'))
    this.changed('user.created')
    this.capture(actor.id, 'workspace_member_removed', {})
  }

  async addWorkspaceMember(actor: Identity, userId: string, role: AssignableWorkspaceRole) {
    if (!actor.superAdmin) throw new Response(this.text.access.forbidden, { status: 403 })
    if (!(await this.repository.userExists(userId))) throw new Response(this.text.account.notFound, { status: 404 })
    if (!(await this.repository.addWorkspaceMember(userId, role))) return
    this.changed('user.created')
    this.capture(actor.id, 'workspace_member_added', { role })
  }

  async listRequests(identity: Identity, ownRequestsOnly = false, filters: RequestFilters = {}): Promise<PublicRequestQueryResult> {
    const admin = identity.role === 'admin'
    const result = await this.repository.queryRequests({
      filters,
      visibleToUserId: !admin && ownRequestsOnly ? identity.id : undefined,
      searchPrivateMetadata: admin,
    })
    const allGroups = await this.repository.listGroups()
    const geometryJobs = await this.repository.listAssetGenerationJobs('geometry')
    const requests = filterAndSortEstimates(await this.publicRequests(identity, result.requests, allGroups, geometryJobs), filters)
    const visibleRequestIds = new Set(requests.map((request) => request.id))
    const groups = allGroups
      .map((group) => ({ ...group, items: group.items.filter((item) => visibleRequestIds.has(item.requestId)) }))
      .filter((group) => admin || group.items.length > 0)
    return {
      facets: { ...result.facets, available: requests.length },
      groups,
      requests,
    }
  }

  /** Requests as the board shows them to this identity, with the tags and geometry jobs given for them. */
  private async publicRequests(
    identity: Identity,
    stored: PrintRequest[],
    allGroups: PrintGroup[],
    jobs: AssetGenerationJob[],
  ): Promise<PublicPrintRequest[]> {
    const admin = identity.role === 'admin'
    const profiles = await this.repository.listInventory('printers')
    const printers = new Map(profiles.map(({ id, name, printType }) => [id, { id, name, printType }] as const))
    const geometryJobs = new Map(jobs.filter((job) => job.stage === 'geometry').map((job) => [job.requestId, job] as const))
    const estimates = await this.estimateBasis()
    // One contact's requests share a requester, so queue fairness and shelves count the person once.
    const contactKeys = stored.some(({ contact }) => contact) ? await this.repository.contactRequesterKeys() : new Map<string, string>()
    return stored.map(
      ({
        fileName: _fileName,
        filePath: _filePath,
        ownerUserId,
        ownerEmail: _ownerEmail,
        ownerName,
        sourceImageUrl: _sourceImageUrl,
        sourceImagePath: _sourceImagePath,
        thumbnailPath: _thumbnailPath,
        previewPath,
        meshPath,
        requestedPrintType,
        automaticPrinterAssignment: _automaticPrinterAssignment,
        materialId,
        modelDimensions,
        modelVolumeMm3,
        modelSurfaceAreaMm2,
        charged,
        contact,
        contactUnsubscribedAt,
        trackingToken,
        quote,
        contactConfirmed,
        ...request
      }) => {
        const mine = ownerUserId === identity.id
        const started = requestStarted(request.counts)
        const printer = request.printerId ? printers.get(request.printerId) : undefined
        const printType = printer?.printType ?? requestedPrintType
        const compatiblePrinters = modelDimensions
          ? profiles.filter((profile) => !profile.archived && profile.printType === printType && printerFitsModel(profile, modelDimensions))
          : undefined
        const geometryJob = geometryJobs.get(request.id)
        const geometryStatus = geometryJob?.status
        const fitState: PublicPrintRequest['fitState'] =
          !_filePath || !printType || (!modelDimensions && geometryStatus === 'failed')
            ? undefined
            : !modelDimensions
              ? 'pending'
              : compatiblePrinters?.length === 0
                ? 'none'
                : request.printerId && compatiblePrinters?.some((profile) => profile.id === request.printerId)
                  ? 'selected_printer'
                  : request.printerId
                    ? 'another_compatible_printer'
                    : undefined
        return {
          ...request,
          ...(admin && charged && { charged }),
          ...(admin && contact && { contact }),
          ...(admin && contactUnsubscribedAt !== undefined && { contactUnsubscribedAt }),
          // What the form quoted the contact, and whether they confirmed their address, are the contact's like their email.
          ...(admin && quote && { quote }),
          ...(admin && contactConfirmed !== undefined && { contactConfirmed }),
          ...((admin || mine) && { trackingToken }),
          requesterId: ownerUserId ?? `contact:${(contact && contactKeys.get(contact.email)) ?? request.id}`,
          requesterName: ownerName,
          mine,
          printType,
          requestedPrintType,
          printer,
          material: materialId ? { id: materialId } : null,
          fitState,
          ...this.estimateFields(
            estimates,
            { modelDimensions, modelVolumeMm3, modelSurfaceAreaMm2, printerId: request.printerId, materialId },
            printType,
          ),
          estimateGeometryStatus: geometryStatus,
          estimateGeometryFailure: geometryJob?.failureKind,
          groups: allGroups.flatMap((group) => {
            return group.items
              .filter((candidate) => candidate.requestId === request.id)
              .map((item) => ({
                id: group.id,
                name: group.name,
                color: group.color,
                parentId: group.parentId,
                status: item.status,
                count: item.count,
              }))
          }),
          hasFile: Boolean(_filePath),
          modelFormat: _fileName ? modelFormat(_fileName) : undefined,
          hasSourceImage: Boolean(_sourceImageUrl || _sourceImagePath),
          hasPreview: !!previewPath,
          hasMesh: !!requestMeshPath({ filePath: _filePath, meshPath }),
          canEdit: admin || (mine && !started),
          canDelete: admin || (mine && !started),
          canArchive: admin || (mine && !started),
        }
      },
    )
  }

  async listPeople() {
    return await this.repository.listPeople()
  }

  async getRequest(id: string) {
    return await this.repository.getRequest(id)
  }

  /** One request as the board lists it for this identity, archived or not. */
  async listedRequest(id: string, identity: Identity) {
    const request = await this.requiredRequest(id)
    const [listed] = await this.publicRequests(
      identity,
      [request],
      await this.repository.listGroups(),
      await this.repository.assetGenerationJobs(id),
    )
    return listed
  }

  /**
   * Prices a print without making or changing a request, as the request estimate prices it (`quotePrint`): an existing
   * request on its printer, in its material, at its quantity; or a measured model, unassigned, with the choices given.
   */
  async quote(
    subject:
      | { requestId: string }
      | (Omit<QuoteInput, 'geometry'> & { model: Pick<PrintRequest, 'modelVolumeMm3' | 'modelSurfaceAreaMm2' | 'modelDimensions'> }),
    identity: Identity,
  ) {
    this.requireAdmin(identity)
    // A request another workspace holds is one that does not exist, whether or not this one has saved its pricing.
    const request = 'requestId' in subject ? await this.listedRequest(subject.requestId, identity) : undefined
    if (!(await this.pricingSaved())) throw new Response(this.text.api.pricingNotSet, { status: 409 })
    const rates = await this.rates()
    const workspace = {
      rates,
      consumables: await this.pricedConsumables(),
      equipment: await this.repository.listInventory('equipment'),
      printerRuns: printerRunCounts(await this.repository.listPrintJobs()),
    }
    let quote: PrintQuote | undefined
    if (request) {
      const estimate = requestPrintEstimate(request)
      const printer = (await this.repository.listInventory('printers')).find(
        ({ id, printType }) => id === request.printer?.id && printType === request.printType,
      )
      quote =
        request.printType && estimate
          ? quotePrint(
              { ...workspace, printer },
              { printType: request.printType, estimate, quantity: request.quantity, materialId: request.material?.id },
            )
          : undefined
    } else if (!('requestId' in subject)) {
      // Estimated and priced as a new request with this model would be now: on the printer it would be given, with
      // calibration and the material's density, so a model's quote and the quote of the request it becomes agree. The
      // target is resolved first, so a print type the workspace does not offer is refused before its material.
      const { printerId } = await this.resolveTarget(subject.printType, undefined, undefined, subject.model.modelDimensions)
      const materialId = await this.checkedMaterial(subject.printType, subject.materialId)
      const printer = (await this.repository.listInventory('printers')).find(({ id }) => id === printerId)
      const fields = this.estimateFields(await this.estimateBasis(), { ...subject.model, materialId, printerId }, subject.printType)
      const estimate = fields.estimatedMaterialUnit && {
        material: fields.automaticEstimatedMaterial,
        materialUnit: fields.estimatedMaterialUnit,
        minutes: fields.automaticEstimatedPrintMinutes,
      }
      quote =
        estimate &&
        quotePrint({ ...workspace, printer }, { printType: subject.printType, estimate, quantity: subject.quantity, materialId })
    }
    if (!quote) throw new Response(this.text.api.noEstimate, { status: 422 })
    return quote
  }

  /** What a request's public tracking page shows, or undefined once the workspace no longer has the request. */
  async trackedRequest(id: string, workspaceName: string, { view = false } = {}): Promise<TrackedRequest | undefined> {
    const request = await this.repository.getRequest(id)
    if (!request) return undefined
    // Opening the page counts once; its background refreshes don't. The request is all the event names.
    if (view) this.capture(id, 'request_tracking_viewed', {})
    return {
      name: request.name,
      quantity: request.quantity,
      // A cover only its source has is never fetched for a signed-out page.
      hasCover: Boolean(request.thumbnailPath || request.sourceImagePath),
      stages: trackingStages(request.counts),
      archived: request.archivedAt !== undefined,
      workspace: { name: workspaceName, hasLogo: Boolean(await this.trackingLogo()) },
    }
  }

  /** The logo a tracking page shows: the one the workspace's emails carry. */
  async trackingLogo() {
    return await this.repository.getSetting<EmailLogo>(EMAIL_LOGO_SETTING)
  }

  /** Gives a request a new tracking link; the old one stops working at once. */
  async rotateTrackingToken(id: string, identity: Identity) {
    this.requireAdmin(identity)
    const token = await this.repository.rotateTrackingToken(id)
    if (!token) throw new Response(this.text.access.notFound, { status: 404 })
    this.changed('request.updated')
    this.capture(identity.id, 'tracking_link_rotated', {})
    return token
  }

  /**
   * Changes a contact request's name and address; a new address starts stage emails again for whoever now has it, and
   * counts as confirmed on a public request, since the admin vouches for it.
   */
  async setRequestContact(id: string, contact: RequestContact, identity: Identity) {
    this.requireAdmin(identity)
    const normalized = requestContact(contact.name, contact.email)
    if (!normalized) throw new Response(this.text.request.invalidContact, { status: 400 })
    const request = await this.requiredRequest(id)
    if (!request.contact) throw new Response(this.text.request.notContactRequest, { status: 409 })
    await this.repository.updateRequest(id, { contact: normalized })
    this.changed('request.updated')
    this.capture(identity.id, 'request_contact_updated', {})
  }

  /**
   * Stops stage emails to a request's contact from an unsubscribe link, when `matches` accepts the address the request
   * still has. False for a request that is gone or whose contact has changed address since the link was sent.
   */
  async unsubscribeContact(requestId: string, matches: (email: string) => boolean) {
    const request = await this.repository.getRequest(requestId)
    if (!request?.contact || !matches(request.contact.email)) return false
    if (!(await this.repository.unsubscribeContact(requestId, request.contact.email, Date.now()))) return false
    this.changed('request.updated')
    return true
  }

  async createRequest(input: NewRequestInput, identity: Identity) {
    await this.assertAssetsMutable()
    const { requester, ...request } = input
    const owner = await this.requester(requester, identity)
    const target = await this.resolveTarget(input.requestedPrintType, input.printerId)
    const printType = await this.requestPrintType(target)
    const id = await this.repository.createRequest({
      ...request,
      ...owner,
      ...target,
      materialId: await this.checkedMaterial(printType, input.materialId),
    })
    this.changed('request.created')
    await this.notifyReceived(id, identity)
    this.capture(identity.id, 'request_created', {
      print_type: printType,
      assignment_state: target.printerId ? 'assigned' : 'unassigned',
      model_source: 'file',
      model_format: modelFormat(input.fileName),
    })
    return id
  }

  async createLinkedRequest(input: NewLinkedRequestInput, identity: Identity) {
    const name = input.name.trim()
    const notes = input.notes?.trim()
    const sourceUrl = input.sourceUrl.trim()
    if (
      !name ||
      name.length > MAX_REQUEST_NAME_LENGTH ||
      !validRequestQuantity(input.quantity) ||
      (notes?.length ?? 0) > MAX_REQUEST_NOTES_LENGTH ||
      !validSourceUrl(sourceUrl)
    ) {
      throw new Response(this.text.request.invalidLinkedRequest, { status: 400 })
    }
    const owner = await this.requester(input.requester, identity)
    if (input.cover) await this.assertCover(input.cover)
    const target = await this.resolveTarget(input.requestedPrintType, input.printerId)
    const printType = await this.requestPrintType(target)
    const id = await this.repository.createRequest({
      name,
      quantity: input.quantity,
      ...owner,
      notes: notes || undefined,
      sourceUrl,
      sourceImageUrl: input.sourceImageUrl,
      ...target,
      materialId: await this.checkedMaterial(printType, input.materialId),
    })
    if (input.cover) {
      await this.repository.recordSourceImagePath(id, await this.writeCover(id, input.cover))
      this.capture(identity.id, 'request_cover_added', { replaced: false })
    }
    this.changed('request.created')
    await this.notifyReceived(id, identity)
    this.capture(identity.id, 'request_created', {
      print_type: printType,
      assignment_state: target.printerId ? 'assigned' : 'unassigned',
      model_source: 'link',
    })
    return id
  }

  /** Puts a person's own picture on a print saved from a link, in place of whatever its source link resolved. */
  async setCover(id: string, bytes: Uint8Array, identity: Identity) {
    const request = await this.requiredRequest(id)
    if (identity.role !== 'admin' && (request.ownerUserId !== identity.id || requestStarted(request.counts))) {
      throw new Response(this.text.access.forbidden, { status: 403 })
    }
    if (request.filePath) throw new Response(this.text.request.coverHasModel, { status: 409 })
    await this.assertCover(bytes)
    const sourceImagePath = await this.writeCover(id, bytes)
    await this.repository.updateRequest(id, { sourceImageUrl: null, sourceImagePath })
    this.changed('request.updated')
    this.capture(identity.id, 'request_cover_added', { replaced: Boolean(request.sourceImageUrl || request.sourceImagePath) })
  }

  private async assertCover(bytes: Uint8Array) {
    if (bytes.byteLength > MAX_COVER_BYTES) {
      throw new Response(this.text.request.coverTooLarge(MAX_COVER_BYTES / 1024 / 1024), { status: 413 })
    }
    if (!imageContentType(bytes)) throw new Response(this.text.request.coverNotImage, { status: 400 })
    await this.assertAssetsMutable()
  }

  // The key is derived from the print alone, so a replacement overwrites the cover in place and never orphans one.
  private async writeCover(requestId: string, bytes: Uint8Array) {
    const key = sourceImageKey(requestId)
    await this.assets.write(key, bytes)
    return key
  }

  async createUploadedRequest(uploadId: string, partPath: string, input: NewUploadedRequestInput, identity: Identity) {
    await this.assertAssetsMutable()
    const completed = await this.repository.getCompletedUpload(uploadId, identity.id)
    if (completed) return completed
    const { requester, ...fields } = input
    const owner = await this.requester(requester, identity)
    const target = await this.resolveTarget(input.requestedPrintType, input.printerId)
    const printType = await this.requestPrintType(target)
    const request: Omit<NewPrintRequest, 'filePath' | 'previewPath' | 'thumbnailPath'> & { fileName: string } = {
      ...fields,
      ...owner,
      ...target,
      materialId: await this.checkedMaterial(printType, input.materialId),
    }
    const requestId = crypto.randomUUID()
    const filePath = this.assets.createPath(requestId, request.fileName)
    const operation: UploadOperation = {
      kind: 'upload',
      uploadId,
      ownerId: identity.id,
      requestId,
      partPath,
      destinationPath: filePath,
      request,
    }
    await this.repository.beginUploadOperation(crypto.randomUUID(), operation)
    const pending = (await this.repository.listOperations()).find(
      (candidate) => candidate.payload.kind === 'upload' && candidate.payload.uploadId === uploadId,
    )
    if (!pending) {
      const result = await this.repository.getCompletedUpload(uploadId, identity.id)
      if (result) return result
      throw new Error('upload operation was not created')
    }
    const id = await this.resumeOperation(pending)
    this.changed('request.created')
    await this.notifyReceived(id!, identity)
    this.capture(identity.id, 'request_created', {
      print_type: printType,
      assignment_state: target.printerId ? 'assigned' : 'unassigned',
      model_source: 'file',
      model_format: modelFormat(request.fileName),
    })
    return id!
  }

  /**
   * Puts a model on a request, keeping its queue position and history: the one a saved link was always
   * waiting for, or a newer file in place of the model the request already has.
   */
  async attachModel(uploadId: string, partPath: string, requestId: string, fileName: string, identity: Identity) {
    await this.assertAssetsMutable()
    const completed = await this.repository.getCompletedUpload(uploadId, identity.id)
    if (completed) return completed
    const request = await this.requiredRequest(requestId)
    if (identity.role !== 'admin') {
      const started = requestStarted(request.counts)
      if (request.ownerUserId !== identity.id || started) throw new Response(this.text.access.forbidden, { status: 403 })
    }
    const printType = await this.requestPrintType(request)
    const operationId = crypto.randomUUID()
    const destinationPath = this.assets.createPath(requestId, fileName)
    const operation: AttachOperation = {
      kind: 'attach',
      uploadId,
      ownerId: identity.id,
      requestId,
      partPath,
      destinationPath,
      fileName,
      ...(request.filePath ? { replaced: this.supersededAssets(request, operationId) } : {}),
    }
    await this.repository.beginUploadOperation(operationId, operation)
    const pending = (await this.repository.listOperations()).find(
      (candidate) => candidate.payload.kind === 'attach' && candidate.payload.uploadId === uploadId,
    )
    if (!pending) {
      const result = await this.repository.getCompletedUpload(uploadId, identity.id)
      if (result) return result
      // A request carries at most one uncommitted operation, so a move or delete in flight blocks the attach.
      throw new Response(this.text.request.changeStillFinishing, { status: 409 })
    }
    const id = await this.resumeOperation(pending)
    this.changed('request.updated')
    this.capture(identity.id, 'request_model_attached', {
      print_type: printType,
      replaced: Boolean(request.filePath),
      model_format: modelFormat(fileName),
    })
    return id!
  }

  // Everything derived from the outgoing mesh goes, including when the replacement reuses its keys: the
  // store refuses to finalize an upload over a file that is still there. The cover is not derived from the
  // model and survives the swap.
  private supersededAssets(request: PrintRequest, operationId: string) {
    return [request.filePath, request.thumbnailPath, request.previewPath, request.meshPath]
      .filter((path): path is string => !!path)
      .map((originalPath) => ({ originalPath, trashPath: this.assets.trashPath(operationId, originalPath) }))
  }

  async repeatRequest(id: string, quantity: number, identity: Identity) {
    if (!validRequestUpdate({ quantity })) throw new Response(this.text.request.invalidQuantity, { status: 400 })
    const source = await this.requiredRequest(id)
    if (identity.role !== 'admin' && source.ownerUserId !== identity.id) throw new Response(this.text.access.forbidden, { status: 403 })
    // A contact's print repeats for the same contact, who has no account to ask again from; a member's goes to whoever repeats it.
    const requester = await this.requester(source.contact ? storedRequester(source) : undefined, identity)
    const materialId = await this.keptMaterial(source)
    if (!source.fileName || !source.filePath) {
      const repeatedId = await this.repository.createRequest({
        name: source.name,
        quantity,
        ...requester,
        notes: source.notes,
        sourceUrl: source.sourceUrl!,
        sourceImageUrl: source.sourceImageUrl,
        printerId: source.printerId,
        requestedPrintType: source.requestedPrintType,
        automaticPrinterAssignment: source.automaticPrinterAssignment,
        materialId,
      })
      // Each print keeps its own cover, so a supplied one would otherwise stay behind with the original.
      const cover = await this.cachedSourceImage(source)
      if (cover) await this.cacheSourceImage(repeatedId, cover)
      this.changed('request.created')
      await this.notifyReceived(repeatedId, identity)
      this.capture(identity.id, 'request_created', {
        print_type: await this.requestPrintType(source),
        assignment_state: source.printerId ? 'assigned' : 'unassigned',
        model_source: 'link',
      })
      return repeatedId
    }
    await this.assertAssetsMutable()
    const newRequestId = crypto.randomUUID()
    const destinationPath = this.assets.createPath(newRequestId, source.fileName)
    const operation: RepeatOperation = {
      kind: 'repeat',
      requestId: source.id,
      newRequestId,
      sourcePath: source.filePath,
      destinationPath,
      request: {
        name: source.name,
        fileName: source.fileName,
        quantity,
        ...requester,
        notes: source.notes,
        sourceUrl: source.sourceUrl,
        sourceImageUrl: source.sourceImageUrl,
        printerId: source.printerId,
        requestedPrintType: source.requestedPrintType,
        automaticPrinterAssignment: source.automaticPrinterAssignment,
        materialId,
      },
    }
    const operationId = crypto.randomUUID()
    await this.repository.beginOperation(operationId, operation)
    const repeatedId = await this.resumeOperation({ id: operationId, state: 'prepared', payload: operation })
    this.changed('request.created')
    await this.notifyReceived(repeatedId!, identity)
    this.capture(identity.id, 'request_created', {
      print_type: await this.requestPrintType(source),
      assignment_state: source.printerId ? 'assigned' : 'unassigned',
      model_source: 'file',
      model_format: modelFormat(source.fileName),
    })
    return repeatedId!
  }

  async moveCopies(input: CopyMoveInput, identity: Identity) {
    this.requireAdmin(identity)
    this.assertUniqueCards([{ id: input.id, status: input.from, tagIds: input.tagIds }], this.text.request.invalidMove)
    const request = await this.planCopyMove(input, this.text.request.invalidMove)
    await this.assertPlatesKept([input])
    if (request.filePath) await this.assertAssetsMutable()
    const movedAt = Date.now()
    await this.repository.moveCopies({ ...input, filePath: request.filePath, movedAt })
    await this.completeOnboardingTask(identity.id, 'move')
    this.changed('request.copiesMoved')
    await this.notifyReady([{ request, to: input.to, count: input.count }], identity)
    this.capture(identity.id, 'request_copies_moved', {
      print_type: await this.requestPrintType(request),
      copy_count: input.count,
      from_status: input.from,
      to_status: input.to,
      operation: 'single',
    })
  }

  async moveCopiesBatch(inputs: CopyMoveInput[], identity: Identity) {
    this.requireAdmin(identity)
    this.assertUniqueCards(
      inputs.map(({ id, from, tagIds }) => ({ id, status: from, tagIds })),
      this.text.request.invalidGroupMove,
    )

    const movedAt = Date.now()
    const plans = await Promise.all(
      inputs.map(async (input) => ({ input, request: await this.planCopyMove(input, this.text.request.invalidGroupMove) })),
    )
    await this.assertPlatesKept(inputs)
    if (plans.some(({ request }) => request.filePath)) await this.assertAssetsMutable()
    await this.repository.moveCopiesBatch(plans.map(({ input, request }) => ({ ...input, filePath: request.filePath, movedAt })))
    await this.completeOnboardingTask(identity.id, 'move')

    this.changed('request.copiesMoved')
    await this.notifyReady(
      plans.map(({ input, request }) => ({ request, to: input.to, count: input.count })),
      identity,
    )
    const printTypes = await Promise.all(plans.map(({ request }) => this.requestPrintType(request)))
    for (const { input, request } of plans) {
      this.capture(identity.id, 'request_copies_moved', {
        print_type: await this.requestPrintType(request),
        copy_count: input.count,
        from_status: input.from,
        to_status: input.to,
        operation: 'batch',
      })
    }
    this.capture(identity.id, 'request_batch_moved', {
      request_count: unique(inputs.map(({ id }) => id)).length,
      copy_count: inputs.reduce((sum, input) => sum + input.count, 0),
      from_statuses: unique(inputs.map(({ from }) => from)),
      to_statuses: unique(inputs.map(({ to }) => to)),
      print_types: unique(printTypes),
    })
  }

  async createGroup(
    input: { name?: string; parentId?: string; status: string; items: { requestId: string; count: number }[] },
    identity: Identity,
  ) {
    this.requireAdmin(identity)
    statusById(input.status)
    const requestedName = input.name?.trim()
    if (
      (requestedName !== undefined && !validPrintGroupName(requestedName)) ||
      new Set(input.items.map((item) => item.requestId)).size !== input.items.length
    ) {
      throw new Response(this.text.request.invalidGroup, { status: 400 })
    }
    for (const item of input.items) {
      const request = await this.requiredRequest(item.requestId)
      if (!Number.isInteger(item.count) || item.count < 1 || (request.counts[input.status] ?? 0) < item.count) {
        throw new Response(this.text.request.invalidGroup, { status: 409 })
      }
    }
    const { name, color } = await this.newTag(requestedName)
    const id = await this.repository.createGroup(name, input.status, color, input.items, input.parentId)
    this.changed('board.changed')
    this.capture(identity.id, 'print_group_created', {
      item_count: input.items.length,
      copy_count: input.items.reduce((sum, item) => sum + item.count, 0),
    })
    return id
  }

  private async newTag(requestedName?: string) {
    const existingGroups = await this.repository.listGroups()
    let sequence = existingGroups.length + 1
    while (printGroupNameTaken(existingGroups, `Tag ${sequence}`)) sequence += 1
    const color = printGroupColors.reduce((selected, candidate) => {
      const selectedCount = existingGroups.filter((group) => group.color === selected).length
      const candidateCount = existingGroups.filter((group) => group.color === candidate).length
      return candidateCount < selectedCount ? candidate : selected
    })
    return { name: requestedName ?? `Tag ${sequence}`, color }
  }

  async updateGroup(
    id: string,
    fields: { name?: string; color?: (typeof printGroupColors)[number]; parentId?: string | null },
    identity: Identity,
  ) {
    this.requireAdmin(identity)
    const groups = await this.repository.listGroups()
    const group = groups.find((candidate) => candidate.id === id)
    if (!group) throw new Response(this.text.request.tagNotFound, { status: 404 })
    if (fields.name !== undefined && !validPrintGroupName(fields.name.trim()))
      throw new Response(this.text.request.invalidTag, { status: 400 })
    await this.repository.updateGroup(id, { ...fields, name: fields.name?.trim() })
    this.changed('board.changed')
  }

  /** Returns the id of the tag created by `createTagName`, if any. */
  async updateCopyTags(input: CopyTagEdit, identity: Identity) {
    this.requireAdmin(identity)
    const { addTagIds, removeTagIds, items } = input
    const tagIds = [...addTagIds, ...removeTagIds]
    const createTagName = input.createTagName?.trim()
    if (
      (createTagName === undefined && tagIds.length === 0) ||
      (createTagName !== undefined && !validPrintGroupName(createTagName)) ||
      items.length === 0 ||
      new Set(tagIds).size !== tagIds.length ||
      new Set(items.map((item) => `${item.requestId}:${item.status}`)).size !== items.length
    ) {
      throw new Response(this.text.request.invalidTagAssignment, { status: 400 })
    }
    for (const item of items) {
      statusById(item.status)
      const request = await this.requiredRequest(item.requestId)
      if (!Number.isInteger(item.count) || item.count < 1 || (request.counts[item.status] ?? 0) < item.count) {
        throw new Response(this.text.request.invalidTagAssignment, { status: 409 })
      }
    }
    const createTag = createTagName === undefined ? undefined : await this.newTag(createTagName)
    const createdTagId = await this.repository.updateCopyTags({ addTagIds, removeTagIds, items }, createTag)
    this.changed('board.changed')
    this.capture(identity.id, 'print_copy_tags_updated', {
      item_count: items.length,
      status_count: new Set(items.map((item) => item.status)).size,
      added_tag_count: addTagIds.length + (createdTagId ? 1 : 0),
      removed_tag_count: removeTagIds.length,
      created_tag: createdTagId !== undefined,
    })
    return createdTagId
  }

  async deleteGroup(id: string, identity: Identity) {
    this.requireAdmin(identity)
    const group = await this.repository.getGroup(id)
    if (!group) throw new Response(this.text.request.groupNotFound, { status: 404 })
    await this.repository.deleteGroup(id)
    this.changed('board.changed')
    this.capture(identity.id, 'print_group_deleted', {
      item_count: group.items.length,
      copy_count: group.items.reduce((sum, item) => sum + item.count, 0),
    })
  }

  async reorderGroupItem(
    groupId: string,
    status: string,
    requestId: string,
    targetRequestId: string,
    edge: 'before' | 'after',
    identity: Identity,
  ) {
    this.requireAdmin(identity)
    statusById(status)
    const group = await this.repository.getGroup(groupId)
    if (!group) throw new Response(this.text.request.groupNotFound, { status: 404 })
    if (
      requestId === targetRequestId ||
      !group.items.some((item) => item.status === status && item.requestId === requestId) ||
      !group.items.some((item) => item.status === status && item.requestId === targetRequestId)
    ) {
      throw new Response(this.text.request.invalidGroupItemReorder, { status: 409 })
    }
    await this.repository.reorderGroupItem(groupId, status, requestId, targetRequestId, edge)
    this.changed('board.changed')
  }

  async moveGroup(id: string, from: string, to: string, identity: Identity) {
    this.requireAdmin(identity)
    statusById(from)
    statusById(to)
    const group = await this.repository.getGroup(id)
    if (!group) throw new Response(this.text.request.groupNotFound, { status: 404 })
    if (from === to) throw new Response(this.text.request.invalidGroupMove, { status: 409 })
    const items = group.items.filter((item) => item.status === from)
    if (items.length === 0) throw new Response(this.text.request.invalidGroupMove, { status: 409 })
    const movedAt = Date.now()
    const plans = await Promise.all(
      items.map(async (item) => {
        const request = await this.requiredRequest(item.requestId)
        if ((request.counts[from] ?? 0) < item.count) throw new Response(this.text.request.invalidGroupMove, { status: 409 })
        return { request, input: { id: item.requestId, from, to, count: item.count } }
      }),
    )
    await this.assertPlatesKept(plans.map(({ input }) => input))
    if (plans.some(({ request }) => request.filePath)) await this.assertAssetsMutable()
    await this.repository.moveGroup(
      id,
      from,
      to,
      plans.map(({ input, request }) => ({ ...input, filePath: request.filePath, movedAt })),
    )
    await this.completeOnboardingTask(identity.id, 'move')
    this.changed('request.copiesMoved')
    await this.notifyReady(
      plans.map(({ input, request }) => ({ request, to, count: input.count })),
      identity,
    )
    this.capture(identity.id, 'print_group_moved', {
      from_status: from,
      to_status: to,
      item_count: items.length,
      copy_count: items.reduce((sum, item) => sum + item.count, 0),
    })
  }

  private async planCopyMove(input: CopyMoveInput, error: string) {
    statusById(input.from)
    statusById(input.to)
    const request = await this.requiredRequest(input.id)
    if (
      !(input.from in request.counts) ||
      !(input.to in request.counts) ||
      input.from === input.to ||
      !Number.isInteger(input.count) ||
      input.count < 1
    ) {
      throw new Response(error, { status: 409 })
    }
    const available = request.counts[input.from]
    if (available < input.count) throw new Response(error, { status: 409 })
    return request
  }

  async reorder(id: string, status: string, order: number, identity: Identity) {
    statusById(status)
    if (status !== initialStatus().id) throw new Response(this.text.request.invalidStatus, { status: 400 })
    if (!Number.isFinite(order)) throw new Error('invalid order')
    const request = await this.requiredRequest(id)
    if (request.ownerUserId !== identity.id) throw new Response(this.text.access.forbidden, { status: 403 })
    await this.repository.reorderRequest(id, order)
    this.changed('request.reordered')
    this.capture(identity.id, 'request_reordered', { status })
  }

  async update(id: string, fields: RequestUpdateFields, identity: Identity) {
    if (typeof id !== 'string' || id.length > 100 || !validRequestUpdate(fields)) {
      throw new Response(this.text.request.invalidUpdate, { status: 400 })
    }
    const request = await this.requiredRequest(id)
    if (!request.filePath && fields.sourceUrl !== undefined && !fields.sourceUrl.trim()) {
      throw new Response(this.text.request.sourceUrlRequired, { status: 400 })
    }
    if (identity.role !== 'admin' && (fields.printerId !== undefined || fields.materialId !== undefined)) {
      throw new Response(this.text.access.forbidden, { status: 403 })
    }
    const previousPrintType = await this.requestPrintType(request)
    let printerId = request.printerId
    let requestedPrintType = request.requestedPrintType
    let automaticPrinterAssignment: boolean | undefined
    const targetChanged = fields.printerId !== undefined || fields.requestedPrintType !== undefined
    if (targetChanged) {
      const target = await this.resolveTarget(
        fields.requestedPrintType,
        fields.printerId,
        request.id,
        request.modelDimensions,
        previousPrintType,
      )
      printerId = target.printerId
      if (printerId !== request.printerId) await this.assertPlatePrintersKept([request.id], printerId)
      requestedPrintType = target.requestedPrintType
      fields.printerId = printerId ?? null
      fields.requestedPrintType = requestedPrintType ?? null
      automaticPrinterAssignment = target.automaticPrinterAssignment
    }
    const printType = await this.requestPrintType({ printerId, requestedPrintType })
    const printTypeChanged = printType !== previousPrintType
    if (identity.role !== 'admin') {
      const started = requestStarted(request.counts)
      if (request.ownerUserId !== identity.id || started) throw new Response(this.text.access.forbidden, { status: 403 })
      fields = {
        name: fields.name,
        quantity: fields.quantity,
        notes: fields.notes,
        sourceUrl: fields.sourceUrl,
        sourceImageUrl: fields.sourceImageUrl,
        requestedPrintType: fields.requestedPrintType,
        printerId: fields.printerId,
        estimatedMaterialOverride: fields.estimatedMaterialOverride,
        estimatedPrintMinutesOverride: fields.estimatedPrintMinutesOverride,
      }
    }
    const materialId =
      fields.materialId !== undefined
        ? ((await this.checkedMaterial(printType, fields.materialId)) ?? null)
        : printTypeChanged && request.materialId
          ? null
          : undefined
    try {
      await this.repository.updateRequest(id, {
        ...fields,
        materialId,
        name: fields.name?.trim(),
        notes: fields.notes?.trim(),
        sourceUrl: fields.sourceUrl?.trim(),
        sourceImageUrl: fields.sourceImageUrl,
        automaticPrinterAssignment,
      })
    } catch (error) {
      if (error instanceof QuantityEditRefused) throw new Response(this.text.request[error.reason], { status: 409 })
      throw error
    }
    if (fields.sourceImageUrl !== undefined && fields.sourceImageUrl !== request.sourceImageUrl) {
      await this.discardCachedSourceImage(request)
    }
    this.changed('request.updated')
    return { printTypeChanged }
  }

  /** Bytes of the cached cover, or undefined when nothing is stored or storage cannot serve it. */
  async cachedSourceImage(request: PrintRequest) {
    if (!request.sourceImagePath) return undefined
    try {
      const asset = await this.assets.read(request.sourceImagePath)
      return new Uint8Array(await new Response(asset.stream).arrayBuffer())
    } catch {
      return undefined
    }
  }

  /** Best effort: a workspace without working storage keeps serving covers straight from the source. */
  async cacheSourceImage(requestId: string, bytes: Uint8Array) {
    let key: string
    try {
      await this.assertAssetsMutable()
      key = await this.writeCover(requestId, bytes)
    } catch {
      return
    }
    await this.repository.recordSourceImagePath(requestId, key)
  }

  private async discardCachedSourceImage(request: PrintRequest) {
    if (!request.sourceImagePath) return
    await this.repository.recordSourceImagePath(request.id, null)
    await this.assets.remove(request.sourceImagePath).catch(() => {})
  }

  /** Puts several prints on one printer, each checked as editing its printer would be. */
  async assignRequests(ids: string[], printerId: string, identity: Identity) {
    this.requireAdmin(identity)
    const uniqueIds = unique(ids)
    if (
      typeof printerId !== 'string' ||
      uniqueIds.length === 0 ||
      uniqueIds.length > MAX_BULK_CARDS ||
      uniqueIds.some((id) => typeof id !== 'string' || id.length > 100)
    ) {
      throw new Response(this.text.request.invalidUpdate, { status: 400 })
    }
    await this.assertPlatePrintersKept(uniqueIds, printerId)
    for (const id of uniqueIds) await this.update(id, { printerId }, identity)
  }

  async archiveRequests(ids: string[], identity: Identity) {
    await this.setArchived(ids, true, identity)
  }

  async unarchiveRequests(ids: string[], identity: Identity) {
    await this.setArchived(ids, false, identity)
  }

  private async setArchived(ids: string[], archive: boolean, identity: Identity) {
    const uniqueIds = unique(ids)
    if (uniqueIds.length === 0 || uniqueIds.length > MAX_BULK_CARDS || uniqueIds.some((id) => typeof id !== 'string' || id.length > 100)) {
      throw new Response(this.text.request.invalidArchive, { status: 400 })
    }
    const targets = []
    for (const id of uniqueIds) {
      const request = await this.repository.getRequest(id)
      if (!request) continue
      if (identity.role !== 'admin') {
        if (request.ownerUserId !== identity.id) throw new Response(this.text.access.forbidden, { status: 403 })
        // Like deletion, requesters may not hide a request once a copy starts — active work stays visible to operators.
        const started = archive && requestStarted(request.counts)
        if (started) throw new Response(this.text.access.forbidden, { status: 403 })
      }
      if (archive === (request.archivedAt !== undefined)) continue
      targets.push(request)
    }
    if (targets.length === 0) return
    await this.repository.setRequestsArchived(
      targets.map(({ id }) => id),
      archive ? Date.now() : null,
    )
    this.changed(archive ? 'request.archived' : 'request.unarchived')
    if (archive)
      await this.notifyStages(
        targets.map((request) => ({ request, stage: 'archived', count: request.quantity })),
        identity,
      )
    for (const request of targets) {
      this.capture(identity.id, archive ? 'request_archived' : 'request_unarchived', {
        print_type: await this.requestPrintType(request),
        copy_count: request.quantity,
      })
    }
  }

  /** Archives requests that have stayed Ready past the workspace's configured delay; does nothing while it is off. */
  async autoArchiveReadyRequests(now = Date.now()) {
    const days = normalizeBoardConfig(await this.repository.getSetting<Partial<BoardConfig>>('board')).autoArchiveDays
    if (days === undefined) return 0
    const due = (requests: Parameters<typeof autoArchiveDue>[0]) => autoArchiveDue(requests, days, now)
    const candidates = due((await this.repository.queryRequests()).requests)
    const ids = await this.repository.archiveRequestsStillDue(candidates, now, due)
    if (ids.length === 0) return 0
    this.changed('request.archived')
    await this.notifyStages({ stage: 'archived', requestIds: ids }, undefined)
    this.capture('server', 'requests_auto_archived', { request_count: ids.length, auto_archive_days: days })
    return ids.length
  }

  /** What deleting these whole requests unlinks, counted so the delete dialog can say so: online store products lose their model. */
  async requestReferences(ids: string[], identity: Identity) {
    this.requireAdmin(identity)
    return { storeProducts: await this.repository.countStoreProductsWithModel(ids) }
  }

  /**
   * The store order a request came from, for anyone who sees the request, since its notes already name the order. A
   * member who sees only their own requests gets a not-found for anyone else's, as the board leaves it out for them.
   */
  async requestStoreOrder(id: string, identity: Identity, ownRequestsOnly = false) {
    const request = await this.requiredRequest(id)
    if (identity.role !== 'admin' && ownRequestsOnly && request.ownerUserId !== identity.id)
      throw new Response(this.text.access.notFound, { status: 404 })
    return (await this.repository.requestStoreOrder(id)) ?? null
  }

  async remove(id: string, identity: Identity) {
    const request = await this.repository.getRequest(id)
    if (!request) return
    if (request.filePath) await this.assertAssetsMutable()
    if (identity.role !== 'admin') {
      // Requesters may withdraw their own request until a copy starts.
      const started = requestStarted(request.counts)
      if (request.ownerUserId !== identity.id || started) throw new Response(this.text.access.forbidden, { status: 403 })
    }
    await this.assertPlatesKept(Object.entries(request.counts).map(([from, count]) => ({ id, from, count })))
    await this.removeRequest(request)
    this.changed('request.deleted')
    this.capture(identity.id, 'request_deleted', {
      print_type: await this.requestPrintType(request),
      copy_count: request.quantity,
      from_statuses: unique(
        Object.entries(request.counts)
          .filter(([, count]) => count > 0)
          .map(([status]) => status),
      ),
      operation: 'single',
    })
  }

  /** Deletes board cards: each input takes `count` copies carrying exactly `tagIds` (none when omitted) from one print's stage. */
  async removeCopiesBatch(inputs: { id: string; status: string; count: number; tagIds?: string[] }[], identity: Identity) {
    this.requireAdmin(identity)
    this.assertUniqueCards(
      inputs.map(({ id, status, tagIds = [] }) => ({ id, status, tagIds })),
      this.text.request.invalidGroupDelete,
    )
    for (const input of inputs) {
      statusById(input.status)
      if (!Number.isInteger(input.count) || input.count < 1) throw new Response(this.text.request.invalidGroupDelete, { status: 409 })
    }
    await this.assertPlatesKept(inputs.map(({ id, status, count }) => ({ id, from: status, count })))
    const plans = await Promise.all(
      unique(inputs.map(({ id }) => id)).map(async (id) => {
        const request = await this.requiredRequest(id)
        const deletions = inputs.filter((input) => input.id === id)
        const stages = unique(deletions.map(({ status }) => status)).map((status) => ({
          status,
          count: deletions.filter((deletion) => deletion.status === status).reduce((sum, deletion) => sum + deletion.count, 0),
        }))
        if (stages.some(({ status, count }) => request.counts[status] < count))
          throw new Response(this.text.request.invalidGroupDelete, { status: 409 })
        const count = stages.reduce((sum, stage) => sum + stage.count, 0)
        return { request, deletions, stages, count, deleteRequest: count === request.quantity }
      }),
    )
    if (plans.some(({ request }) => request.filePath)) await this.assertAssetsMutable()
    const removedRequests = plans.filter(({ deleteRequest }) => deleteRequest)
    const trashGroupId = crypto.randomUUID()
    const assets = removedRequests.flatMap(({ request }) => this.requestTrashAssets(request, trashGroupId))
    const trashed: typeof assets = []
    try {
      const staged = await Promise.allSettled(
        assets.map(async (asset) => {
          if (await this.nothingToMove(asset.originalPath, asset.trashPath)) return
          await this.assets.ensureMoved(asset.originalPath, asset.trashPath)
          return asset
        }),
      )
      for (const result of staged) {
        if (result.status === 'fulfilled' && result.value) trashed.push(result.value)
      }
      const failure = staged.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failure) throw failure.reason
      await this.repository.deleteCopiesBatch(
        plans.flatMap(({ deletions, deleteRequest }) =>
          deletions.map(({ id, status, count, tagIds }) => ({ id, status, count, tagIds, deleteRequest })),
        ),
      )
    } catch (error) {
      await Promise.all(trashed.map((asset) => this.assets.ensureMoved(asset.trashPath, asset.originalPath)))
      throw error
    }
    void Promise.allSettled(assets.map((asset) => this.assets.purgeTrash(asset.trashPath)))
    this.changed('request.copiesDeleted')
    const printTypes = await Promise.all(plans.map(({ request }) => this.requestPrintType(request)))
    for (const [index, { stages, count, deleteRequest }] of plans.entries()) {
      const print_type = printTypes[index]
      if (deleteRequest) {
        this.capture(identity.id, 'request_deleted', {
          print_type,
          copy_count: count,
          ...(stages.length === 1 ? { from_status: stages[0].status } : { from_statuses: stages.map(({ status }) => status) }),
          operation: 'batch',
        })
        continue
      }
      for (const stage of stages) {
        this.capture(identity.id, 'request_copies_deleted', {
          print_type,
          copy_count: stage.count,
          from_status: stage.status,
          operation: 'batch',
        })
      }
    }
    this.capture(identity.id, 'request_batch_deleted', {
      request_count: plans.length,
      copy_count: inputs.reduce((sum, input) => sum + input.count, 0),
      deleted_request_count: removedRequests.length,
      from_statuses: unique(inputs.map(({ status }) => status)),
      print_types: unique(printTypes),
    })
  }

  /**
   * Refuses for now, with a 423 as a storage migration does, while a store model copy for one of this user's requests may
   * still be uploading, here or on another instance.
   */
  async assertNoCopyRunning(userId: string) {
    const idleBefore = Date.now() - STALE_MODEL_COPY_MS
    const copies = (await this.ownedOperations(userId)).filter(({ payload }) => payload.kind === 'copyModel')
    if (copies.some(({ updatedAt = 0 }) => updatedAt >= idleBefore))
      throw new Response(this.text.request.changeStillFinishing, { status: 423 })
  }

  private async ownedOperations(userId: string) {
    const operations = await Promise.all(
      (await this.repository.listOperations()).map(async (operation) => {
        if (operation.payload.kind === 'upload' || operation.payload.kind === 'attach') {
          return { operation, owned: operation.payload.ownerId === userId }
        }
        const requestOwnerId = (await this.repository.getRequest(operation.payload.requestId))?.ownerUserId
        const owned =
          operation.payload.kind === 'delete'
            ? operation.payload.ownerUserId === userId || requestOwnerId === userId
            : requestOwnerId === userId
        return { operation, owned }
      }),
    )
    return operations.filter(({ owned }) => owned).map(({ operation }) => operation)
  }

  /**
   * Deletes a user's requests with their account. `assertNoCopyRunning` belongs before the deletion's first change: by now
   * part of the account may be gone, so a store model copy that began since is ended rather than waited for.
   */
  async removeOwnedRequests(userId: string) {
    await this.assertAssetsMutable()
    for (const operation of await this.ownedOperations(userId)) {
      if (operation.payload.kind === 'copyModel') {
        await this.endCopy(operation.id, operation.payload)
        continue
      }
      await this.resumeOperation(operation)
      if ((await this.repository.listOperations()).some(({ id }) => id === operation.id)) throw new Error('storage cleanup is incomplete')
    }
    const requests = (await this.repository.queryRequests({ ownerUserId: userId, includeArchived: true })).requests
    for (const { id } of requests) await this.removeOwnedRequest(id)
    const uploadIds = await this.repository.uploadIdsOwnedBy(userId)
    for (const uploadId of uploadIds) {
      await this.uploads.remove(uploadId)
      await this.staging.remove(this.staging.uploadPart(uploadId))
    }
    await this.repository.deleteUploadSessions(userId)
    if (requests.length > 0) this.changed('request.deleted')
  }

  /** A copy that begins for the request before its deletion does refuses the deletion, so it is ended first. */
  private async removeOwnedRequest(id: string) {
    for (let attempt = 1; ; attempt++) {
      // Read each time, since a copy that finished meanwhile gave the request a file to delete.
      const request = await this.repository.getRequest(id)
      if (!request) return
      try {
        return await this.removeRequest(request, true)
      } catch (error) {
        if (!(error instanceof Response) || error.status !== 409 || attempt === 10) throw error
        const pending = (await this.repository.listOperations()).filter(({ payload }) => payload.requestId === id)
        // With nothing pending, a copy finished by itself since, and the deletion runs again.
        if (pending.some(({ payload }) => payload.kind !== 'copyModel')) throw error
        for (const copy of pending) await this.endCopy(copy.id, copy.payload as CopyModelOperation)
      }
    }
  }

  private async removeRequest(request: PrintRequest, purgeBeforeDelete = false) {
    const operationId = crypto.randomUUID()
    const operation: DeleteOperation = {
      kind: 'delete',
      requestId: request.id,
      ownerUserId: request.ownerUserId ?? undefined,
      purgeBeforeDelete,
      assets: this.requestTrashAssets(request, operationId),
    }
    try {
      await this.repository.beginOperation(operationId, operation)
      await this.resumeOperation({ id: operationId, state: 'prepared', payload: operation })
    } catch (error) {
      const pendingDelete =
        error instanceof Response && error.status === 409
          ? (await this.repository.listOperations()).find(
              (candidate) => candidate.payload.kind === 'delete' && candidate.payload.requestId === request.id,
            )
          : undefined
      if (!pendingDelete) throw error
      await this.resumeOperation(pendingDelete)
    }
  }

  async storeConnections(identity: Identity) {
    this.requireAdmin(identity)
    const [connections, products, models] = await Promise.all([
      this.repository.listStoreConnections(),
      this.repository.listStoreProducts(),
      this.repository.listStoreModels(),
    ])
    return { connections, products, models }
  }

  /**
   * Connects an online store: `register` sets up its webhook to the URL of the connection's new ID and hands back the
   * encrypted credentials to keep, so nothing is stored for a store that refused. A connect that loses a race for the
   * same store keeps nothing either, and `unregister` removes the webhook it set up.
   */
  async connectStore(
    provider: StoreProvider,
    shop: string,
    register: (id: string) => Promise<Pick<StoreConnectionRecord, 'credentialsJson' | 'webhookId'>>,
    unregister: (connection: StoreConnectionRecord) => Promise<void>,
    identity: Identity,
  ) {
    this.requireAdmin(identity)
    const connections = await this.repository.listStoreConnections()
    if (connections.length >= MAX_STORE_CONNECTIONS) {
      throw new Response(this.text.stores.tooMany(MAX_STORE_CONNECTIONS), { status: 409 })
    }
    // A second connection to one store would record each of its orders twice. Checking first spares the store a webhook
    // it would only lose again; the unique index settles two connects that both pass.
    const alreadyConnected = () => new Response(this.text.stores.alreadyConnected, { status: 409 })
    if (connections.some((connection) => connection.provider === provider && connection.shop === shop)) throw alreadyConnected()
    const id = crypto.randomUUID()
    const connection = { id, provider, shop, ...(await register(id)) }
    if (!(await this.repository.createStoreConnection(connection, Date.now()))) {
      await unregister(connection).catch((error: unknown) => this.telemetry.exception(error, { source: 'store_connect_race' }))
      throw alreadyConnected()
    }
    this.changed('stores.changed')
    this.capture(identity.id, 'store_connected', { provider })
    return id
  }

  /** Forgets a store, its product links, and its order lines, after `unregister` tried to remove its webhook. */
  async disconnectStore(id: string, unregister: (connection: StoreConnectionRecord) => Promise<void>, identity: Identity) {
    this.requireAdmin(identity)
    const connection = await this.repository.storeConnection(id)
    if (!connection) throw new Response(this.text.stores.notFound, { status: 404 })
    await unregister(connection).catch((error: unknown) => this.telemetry.exception(error, { source: 'store_disconnect' }))
    await this.repository.deleteStoreConnection(id)
    this.changed('stores.changed')
    this.capture(identity.id, 'store_disconnected', { provider: connection.provider })
  }

  /**
   * Decides what a store product prints as: a request whose model it prints, a print type and material, or nothing. A
   * product that is not printed keeps its model and material, so printing it again restores them.
   */
  async linkStoreProduct(connectionId: string, link: StoreProductLink, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.storeConnection(connectionId))) throw new Response(this.text.stores.notFound, { status: 404 })
    await this.assertStoreLink(connectionId, link)
    await this.repository.setStoreProductLink(connectionId, link, Date.now())
    this.changed('stores.changed')
    this.capture(identity.id, 'store_product_linked', {
      printed: link.printed,
      has_model: Boolean(link.modelRequestId),
      has_material: Boolean(link.consumableId),
    })
    // Requests its earlier orders made without a model get this one; `copyStoreModels` copies it.
    if (!link.printed || !link.modelRequestId) return []
    const waiting = await this.repository.storeRequestsWaitingForModel(connectionId, link.productId)
    return await this.beginModelCopies(link.modelRequestId, waiting)
  }

  /**
   * A printed product's model must have a file; one that is not printed only keeps its model for later, so the model may
   * have lost its file meanwhile. A newly chosen material must be in use; one archived after the product chose it stays
   * while the rest changes.
   */
  private async assertStoreLink(connectionId: string, link: StoreProductLink) {
    const invalid = new Response(this.text.stores.invalidLink, { status: 400 })
    if (link.modelRequestId) {
      const model = await this.repository.getRequest(link.modelRequestId)
      if (!model || (link.printed && !model.filePath)) throw invalid
    }
    if (!link.consumableId) return
    const material = (await this.repository.listInventory('consumables')).find((consumable) => consumable.id === link.consumableId)
    if (!material || (material.kind !== 'filament' && material.kind !== 'resin')) throw invalid
    if (material.archived && (await this.repository.storeProductLink(connectionId, link.productId))?.consumableId !== material.id)
      throw invalid
  }

  /**
   * Records the lines of a paid order a store sent, once each, and makes a request of each line whose product is
   * printed or not linked yet. Returns the model copies those requests wait on, which `copyStoreModels` makes once the
   * store has its answer: a store gives a delivery seconds before it gives up and sends it again.
   */
  async receiveStoreOrder(connectionId: string, provider: StoreProvider, order: StoreOrder) {
    const connection = await this.repository.storeConnection(connectionId)
    if (!connection) return []
    const [links, consumables, offered, requester, pickPrinter] = await Promise.all([
      Promise.all(
        order.lines.map(async (line) => line.productId && (await this.repository.storeProductLink(connectionId, line.productId))),
      ),
      this.consumables(),
      storedWorkspacePrintTypes(this.repository),
      this.storeRequester(order),
      this.printerPicker(),
    ])
    const orderUrl = storeOrderUrl(provider, connection.shop, order.id)
    const requests = new Map<string, NewPrintRequest>()
    const models = new Map<string, string>()
    for (const [index, line] of order.lines.entries()) {
      const link = links[index] || undefined
      // A line without a product, such as a custom item, never shows among the products to link, so it is only recorded.
      if (!line.productId || (link && !link.printed)) continue
      const request = lineRequest(provider, order, line, orderUrl, this.text.stores)
      const { printType, materialId } = storeLineTarget(line, link?.consumableId, consumables, offered)
      requests.set(line.id, { ...request, ...requester, ...pickPrinter(printType, request.quantity), materialId })
      if (link?.modelRequestId) models.set(line.id, link.modelRequestId)
    }
    const recorded = await this.repository.recordStoreOrder(connectionId, order, requests, Date.now())
    if (!recorded.length) return []
    this.changed('stores.changed')
    const made = recorded.filter((line) => line.requestId)
    if (made.length) this.changed('request.created')
    this.capture('server', 'store_order_received', { provider, line_count: recorded.length, request_count: made.length })
    const copies: PendingOperation[] = []
    for (const { lineId, requestId } of made) {
      const model = models.get(lineId)
      if (model) copies.push(...(await this.beginModelCopies(model, [requestId!])))
    }
    return copies
  }

  /** A store order's requests are for its buyer as a contact, or the workspace owner's when the store names nobody to reach. */
  private async storeRequester(order: StoreOrder) {
    const contact = order.buyer && requestContact(order.buyer.name, order.buyer.email)
    if (contact) return requesterColumns({ kind: 'contact', ...contact })
    const owner = await this.repository.workspaceOwnerId()
    if (!owner) throw new Error('the workspace has no owner')
    return requesterColumns({ kind: 'member', userId: owner })
  }

  /** Journals a copy of the model request's model for each request, so a restart finishes the ones it interrupts. */
  private async beginModelCopies(modelRequestId: string, requestIds: string[]) {
    const model = await this.repository.getRequest(modelRequestId)
    if (!model?.fileName || !model.filePath) return []
    const copies: PendingOperation[] = []
    for (const requestId of requestIds) {
      const payload: CopyModelOperation = {
        kind: 'copyModel',
        requestId,
        sourceRequestId: model.id,
        sourcePath: model.filePath,
        destinationPath: this.assets.createPath(requestId, model.fileName),
        fileName: model.fileName,
      }
      const id = crypto.randomUUID()
      const at = Date.now()
      try {
        await this.repository.beginOperation(id, payload, at)
      } catch (error) {
        // Another change to the request began meanwhile, such as the same copy from a second save, and settles the model;
        // or the request was deleted since the list, and needs none.
        if (error instanceof Response && (error.status === 409 || error.status === 404)) continue
        throw error
      }
      copies.push({ id, state: 'prepared', payload, updatedAt: at })
    }
    return copies
  }

  /**
   * Makes the model copies store requests wait on, one at a time, and returns the requests that got one. A copy that
   * fails is dropped and reported, so its request waits for the next model its product links, and the rest go on.
   */
  async copyStoreModels(copies: PendingOperation[]) {
    const copied: string[] = []
    for (const copy of copies) {
      try {
        const requestId = await this.runCopy(copy)
        if (requestId) copied.push(requestId)
      } catch (error) {
        this.telemetry.exception(error, { source: 'store_model_copy' })
      }
    }
    if (copied.length) this.changed('request.updated')
    return copied
  }

  /**
   * Finishes the store model copies a failure left journaled, such as a database error once the file was written, so
   * their requests are not locked until the next start. Only copies idle for `STALE_MODEL_COPY_MS` are taken: one still
   * running renews its row however long its upload takes, so it is left alone. While a storage migration pauses assets
   * every copy waits for a later sweep rather than fail and drop. Returns the requests that got their model.
   */
  async recoverStoreModelCopies(now: number) {
    try {
      await this.assertAssetsMutable()
    } catch (error) {
      if (error instanceof Response) return []
      throw error
    }
    const stale = await this.repository.listOperations(now - STALE_MODEL_COPY_MS)
    return await this.copyStoreModels(stale.filter((operation) => operation.payload.kind === 'copyModel'))
  }

  /**
   * Removes a model copy its request did not take, unless something else uses the file: the request, or any other pending
   * operation, since the run that took the copy and a model attached under the same name write to the same key. A run still
   * holding its copy passes the copy's `id`, so its own journal row does not count.
   */
  private async dropModelCopy({ requestId, destinationPath }: CopyModelOperation, id?: string) {
    // The journal before the request, so an operation that finishes in between shows up as the request's file.
    const operations = await this.repository.listOperations()
    if (operations.some((operation) => operation.id !== id && operationPaths(operation.payload).includes(destinationPath))) return
    if ((await this.repository.getRequest(requestId))?.filePath === destinationPath) return
    await this.assets.remove(destinationPath).catch(() => undefined)
  }

  /** Ends a copy whose request is being deleted. A run still writing it loses its claim, stops, and drops the file too. */
  private async endCopy(id: string, payload: CopyModelOperation) {
    await this.repository.abandonOperation(id)
    await this.dropModelCopy(payload)
  }

  /**
   * Replays the journal after a start. Each store model copy is claimed first, as the sweep claims it, so one another run
   * took since the list was read stays that run's. With other instances about, `copiesIdleBefore` leaves a copy changed
   * since then to the sweep: it may still be running on another instance, and the sweep takes it once it sits idle.
   */
  async recoverOperations({ copiesIdleBefore }: { copiesIdleBefore?: number } = {}) {
    for (const operation of await this.repository.listOperations()) {
      if (operation.payload.kind === 'copyModel') {
        if (copiesIdleBefore !== undefined && (operation.updatedAt ?? 0) >= copiesIdleBefore) continue
        // Storage can recover while this process runs, so a copy may be running here with no other instance about.
        if (!runningCopies.has(operation.id)) await this.runCopy(operation)
        continue
      }
      await this.resumeOperation(operation)
    }
  }

  /**
   * Claims a journaled copy and finishes it. A copy another run changed since it was read, such as the sweep taking one
   * a long batch had not reached yet, is that run's to finish.
   */
  private async runCopy(copy: PendingOperation) {
    let { updatedAt } = copy
    if (updatedAt !== undefined) {
      const now = Math.max(Date.now(), updatedAt + 1)
      if (!(await this.repository.claimOperation(copy.id, updatedAt, now))) return
      updatedAt = now
    }
    const run = Symbol(copy.id)
    runningCopies.set(copy.id, run)
    try {
      return await this.resumeOperation({ ...copy, updatedAt })
    } finally {
      // A run that hung may end after the one that took its copy began.
      if (runningCopies.get(copy.id) === run) runningCopies.delete(copy.id)
    }
  }

  /** `live` while a visitor waits on the operation, rather than replaying it after a restart. */
  private async resumeOperation(operation: PendingOperation, { live = false } = {}) {
    if (operation.payload.kind === 'move') {
      const request = await this.repository.getRequest(operation.payload.requestId)
      if (!request) {
        await this.repository.abandonOperation(operation.id)
        return
      }
      if (operation.state !== 'committed' && (request.counts[operation.payload.fromStatus] ?? 0) < operation.payload.count) {
        const [sourceExists, destinationExists] = await Promise.all([
          this.assets.exists(operation.payload.sourcePath),
          this.assets.exists(operation.payload.destinationPath),
        ])
        if (!sourceExists && destinationExists && request.filePath === operation.payload.sourcePath) {
          await this.assets.ensureMoved(operation.payload.destinationPath, operation.payload.sourcePath)
        }
        await this.repository.abandonOperation(operation.id)
        return
      }
      if (operation.state === 'prepared') {
        if (!(await this.nothingToMove(operation.payload.sourcePath, operation.payload.destinationPath))) {
          await this.assets.ensureMoved(operation.payload.sourcePath, operation.payload.destinationPath)
        }
        await this.repository.markOperationAssetsMoved(operation.id)
      }
      if (operation.state !== 'committed') {
        await this.repository.completeMoveOperation(operation.id, {
          id: operation.payload.requestId,
          from: operation.payload.fromStatus,
          to: operation.payload.toStatus,
          count: operation.payload.count,
          order: operation.payload.order,
          movedAt: operation.payload.movedAt,
          filePath: operation.payload.destinationPath,
        })
      }
      await this.repository.finishOperation(operation.id)
      return
    }

    if (operation.payload.kind === 'upload') {
      if (operation.state === 'prepared') {
        try {
          await this.staging.finalizeUpload(
            operation.payload.uploadId,
            operation.payload.partPath,
            operation.payload.destinationPath,
            this.assets,
          )
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          // ENOENT normally means a crash-recovery replay whose staged part
          // was already consumed. If the part is still intact, the
          // destination failed — surface it instead of dropping the upload.
          if ((await this.staging.size(operation.payload.partPath)) > 0) throw error
          await this.assets.remove(operation.payload.destinationPath).catch(() => undefined)
          await this.repository.abandonOperation(operation.id)
          return
        }
        await this.repository.markOperationAssetsMoved(operation.id)
      }
      const id = await this.repository.completeUploadOperation(operation.id, operation.payload)
      await this.completeOnboardingTask(operation.payload.ownerId, 'upload')
      await this.repository.finishOperation(operation.id)
      return id
    }

    if (operation.payload.kind === 'attach') {
      const replaced = operation.payload.replaced ?? []
      if (operation.state === 'prepared') {
        // The superseded model moves out first: a replacement under the same file name lands on its key.
        for (const asset of replaced) {
          if (await this.nothingToMove(asset.originalPath, asset.trashPath)) continue
          await this.assets.ensureMoved(asset.originalPath, asset.trashPath)
        }
        try {
          await this.staging.finalizeUpload(
            operation.payload.uploadId,
            operation.payload.partPath,
            operation.payload.destinationPath,
            this.assets,
          )
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          if ((await this.staging.size(operation.payload.partPath)) > 0) throw error
          await this.assets.remove(operation.payload.destinationPath).catch(() => undefined)
          // Dropping the swap leaves the request on its old model, so put those assets back first.
          for (const asset of replaced) await this.assets.ensureMoved(asset.trashPath, asset.originalPath).catch(() => undefined)
          await this.repository.abandonOperation(operation.id)
          return
        }
        await this.repository.markOperationAssetsMoved(operation.id)
      }
      const { requestId: id, unreplaced } = await this.repository.completeAttachOperation(operation.id, operation.payload)
      // A model or generated file that landed after the upload read the request: nothing names it now.
      await Promise.allSettled(unreplaced.map((path) => this.assets.remove(path)))
      await this.completeOnboardingTask(operation.payload.ownerId, 'upload')
      const purged = await Promise.allSettled(replaced.map((asset) => this.assets.purgeTrash(asset.trashPath)))
      if (purged.every((result) => result.status === 'fulfilled')) await this.repository.finishOperation(operation.id)
      return id
    }

    if (operation.payload.kind === 'guestUpload') {
      const { partPath, destinationPath } = operation.payload
      if (operation.state === 'prepared') {
        try {
          await this.staging.publishUpload(partPath, destinationPath, this.assets)
        } catch (error) {
          // A missing part is a replay whose model already moved, unless the part is still there; a full store stays full.
          const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' && (await this.staging.size(partPath)) === 0
          if (!missing && (error as { status?: number }).status !== 413) throw error
          await this.assets.remove(destinationPath).catch(() => undefined)
          await this.staging.remove(partPath).catch(() => undefined)
          await this.repository.abandonOperation(operation.id)
          // A replay drops the submission quietly, so the rest of recovery still runs; only a waiting visitor hears why.
          if (missing || !live) return
          throw new Response(this.text.requestForm.storageFull, { status: 413 })
        }
        await this.repository.markOperationAssetsMoved(operation.id)
      }
      // A replayed submission's visitor never got a confirmation email, so its request holds no token for one.
      const id = await this.repository.completeGuestUploadOperation(operation.id, { forgetConfirmation: !live })
      await this.repository.finishOperation(operation.id)
      // The tus upload's own record goes too; distributed staging already removed it with the part.
      await this.uploads.remove(operation.payload.uploadId).catch(() => undefined)
      return id
    }

    if (operation.payload.kind === 'repeat') {
      if (operation.state === 'prepared') {
        try {
          await this.copyAsset(operation.payload.sourcePath, operation.payload.destinationPath).catch((error) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
              throw new Response(this.text.request.sourceModelNotFound, { status: 404 })
            throw error
          })
          await this.repository.markOperationAssetsMoved(operation.id)
        } catch (error) {
          await this.assets.remove(operation.payload.destinationPath).catch(() => undefined)
          await this.repository.abandonOperation(operation.id)
          throw error
        }
      }
      const id = await this.repository.completeRepeatOperation(operation.id, operation.payload)
      await this.repository.finishOperation(operation.id)
      return id
    }

    if (operation.payload.kind === 'copyModel') {
      // The request already points at the copy; only the journal row is left.
      if (operation.state === 'committed') {
        await this.repository.finishOperation(operation.id)
        return
      }
      if (operation.state === 'prepared') {
        // A request deleted, or given a model by hand, since the copy began needs none.
        const request = await this.repository.getRequest(operation.payload.requestId)
        if (!request || request.filePath) {
          await this.repository.abandonOperation(operation.id)
          return
        }
        const hold = new ModelCopyHold(
          operation.updatedAt ?? 0,
          (updatedAt, now) => this.repository.claimOperation(operation.id, updatedAt, now),
          (reason) => this.telemetry.exception(reason, { source: 'store_model_copy' }),
        )
        try {
          await this.assertAssetsMutable()
          await this.copyAsset(operation.payload.sourcePath, operation.payload.destinationPath, hold)
        } catch (error) {
          if (!(await hold.release())) return await this.dropModelCopy(operation.payload)
          // Dropping the copy frees the request, which waits for the next model its product links. A model whose request
          // was deleted meanwhile is expected; anything else is reported.
          await this.dropModelCopy(operation.payload, operation.id)
          await this.repository.abandonOperation(operation.id)
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.telemetry.exception(error, { source: 'store_model_copy' })
          return
        }
        if (!(await hold.release())) return await this.dropModelCopy(operation.payload)
        await this.repository.markOperationAssetsMoved(operation.id)
      }
      const copied = await this.repository.completeCopyModelOperation(operation.id, operation.payload)
      if (!copied) await this.dropModelCopy(operation.payload, operation.id)
      await this.repository.finishOperation(operation.id)
      return copied ? operation.payload.requestId : undefined
    }

    if (operation.state === 'prepared') {
      for (const asset of operation.payload.assets) {
        if (await this.nothingToMove(asset.originalPath, asset.trashPath)) continue
        await this.assets.ensureMoved(asset.originalPath, asset.trashPath)
      }
      await this.repository.markOperationAssetsMoved(operation.id)
    }
    if (operation.payload.purgeBeforeDelete && operation.state !== 'committed') {
      await Promise.all(operation.payload.assets.map((asset) => this.assets.purgeTrash(asset.trashPath)))
      await this.repository.completeDeleteOperation(operation.id, operation.payload.requestId)
      await this.repository.finishOperation(operation.id)
      return
    }
    if (operation.state !== 'committed') await this.repository.completeDeleteOperation(operation.id, operation.payload.requestId)
    const purged = await Promise.allSettled(operation.payload.assets.map((asset) => this.assets.purgeTrash(asset.trashPath)))
    if (purged.every((result) => result.status === 'fulfilled')) await this.repository.finishOperation(operation.id)
  }

  /**
   * Copies a stored model to a new key; a whole copy an earlier attempt left is kept, a partial one replaced. With
   * `hold`, the copy stops when the hold does.
   */
  private async copyAsset(sourcePath: string, destinationPath: string, hold?: ModelCopyHold) {
    const source = await this.assets.read(sourcePath)
    const existing = await this.assets.stat(destinationPath)
    if (existing?.size === source.size) return
    hold?.signal.throwIfAborted()
    if (existing) await this.assets.remove(destinationPath)
    hold?.signal.throwIfAborted()
    await this.assets.writeStream(destinationPath, hold ? hold.watch(source.stream) : source.stream, source.size)
  }

  private async requiredRequest(id: string) {
    const request = await this.repository.getRequest(id)
    if (!request) throw new Response(this.text.access.notFound, { status: 404 })
    return request
  }

  /** Rejects an empty batch, a card named twice, and a tag named twice for one card; a card without `tagIds` is any copies. */
  private assertUniqueCards(cards: { id: string; status: string; tagIds?: string[] }[], error: string) {
    const keys = cards.map(({ id, status, tagIds }) => `${id}:${status}:${tagIds ? printGroupCohortKey(tagIds) : '*'}`)
    if (
      cards.length === 0 ||
      new Set(keys).size !== cards.length ||
      cards.some(({ tagIds = [] }) => new Set(tagIds).size !== tagIds.length)
    ) {
      throw new Response(error, { status: 400 })
    }
  }

  private requestTrashAssets(request: PrintRequest, operationId: string) {
    return requestAssetPaths(request).map((originalPath) => ({
      originalPath,
      trashPath: this.assets.trashPath(operationId, originalPath),
    }))
  }

  // ensureMoved throws a raw Error when neither endpoint exists — the source
  // file is gone from storage and it was never moved to the destination. That
  // error is not a Response, so it slips past rpc() and surfaces to the browser
  // as an unhandled exception on a board action. When there is nothing left to
  // move, callers skip the physical move and let the logical change proceed.
  private async nothingToMove(source: string, destination: string) {
    const [sourceExists, destinationExists] = await Promise.all([this.assets.exists(source), this.assets.exists(destination)])
    return !sourceExists && !destinationExists
  }

  /** Records what one step used at today's prices, returning the transaction that undoes it. */
  async recordStepUsage(input: StepUsageInput, identity: Identity) {
    await this.requireUsageTracking(identity)
    const request = await this.repository.getRequest(input.requestId)
    if (!request) throw new Response(this.text.access.notFound, { status: 404 })
    const printers = await this.repository.listInventory('printers')
    const printer = input.printerId ? printers.find(({ id }) => id === input.printerId) : undefined
    if (input.printerId && !printer) throw new Response(this.text.request.unknownPrinter, { status: 400 })
    const consumables = await this.pricedConsumables()
    const material = input.consumableId ? consumables.find(({ id }) => id === input.consumableId) : undefined
    if (input.consumableId && !material) throw new Response(this.text.usage.unknownConsumable, { status: 400 })
    const assigned = request.printerId ? printers.find(({ id }) => id === request.printerId) : undefined
    const printType =
      printer?.printType ??
      assigned?.printType ??
      request.requestedPrintType ??
      (material && isPrintType(material.kind) ? material.kind : undefined)
    if (material && material.kind !== printType) throw new Response(this.text.usage.materialMismatch, { status: 400 })
    const items = await this.repository.listInventory('equipment')
    const equipment = unique(input.equipmentIds ?? []).map((id) => items.find((item) => item.id === id))
    if (equipment.some((item) => !item)) throw new Response(this.text.usage.unknownEquipment, { status: 400 })
    const estimates = await this.estimateBasis()
    // The step is estimated on the printer and in the material it ran with, where it names them.
    const ran = { ...request, printerId: printer?.id ?? request.printerId, materialId: material?.id ?? request.materialId }
    const drafts = stepUsageDrafts(input, {
      rates: estimates.settings,
      printer,
      estimate: requestPrintEstimate({ ...request, printType, ...this.estimateFields(estimates, ran, printType) }),
      material,
      equipment: equipment.filter((item): item is EquipmentItem => item !== undefined),
      consumables,
    })
    const covering =
      input.stage === 'printing' && input.outcome !== 'failed'
        ? coveringPlateTransaction(
            await this.repository.listPlates(),
            await this.repository.printingUsage([request.id]),
            request.id,
            input.copies,
          )
        : undefined
    const recorded = covering ? await this.appendCoveredUsage(drafts, covering, identity) : await this.appendUsage(drafts, identity)
    this.capture(identity.id, 'usage_step_recorded', {
      stage: input.stage,
      print_type: printType,
      copy_count: input.copies,
      event_count: recorded.events.length,
      has_printer: Boolean(printer),
      has_material: Boolean(material),
      equipment_count: equipment.length,
      outcome: input.outcome,
    })
    return recorded
  }

  async recordStockMovement(input: StockMovementInput, identity: Identity) {
    await this.requireUsageTracking(identity)
    const consumables = await this.consumables()
    const consumable = consumables.find(({ id }) => id === input.consumableId)
    if (!consumable) throw new Response(this.text.usage.unknownConsumable, { status: 400 })
    if ((await this.spoolmanStock(consumables)).has(consumable.id)) throw new Response(this.text.usage.managedBySpoolman, { status: 409 })
    if (input.kind === 'replace' && input.printerId && !(await this.printer(input.printerId)))
      throw new Response(this.text.request.unknownPrinter, { status: 400 })
    const amount =
      input.kind === 'correction' ? input.counted - stockLevels([consumable], await this.repository.stockTotals())[0].onHand : input.amount
    const recorded = await this.appendUsage(
      [
        {
          stage: 'stock',
          kind: input.kind,
          ...(input.kind === 'replace' && input.printerId && { printerId: input.printerId }),
          ...consumed((await this.landed([consumable]))[0]),
          amount,
        },
      ],
      identity,
    )
    this.capture(identity.id, 'stock_movement_recorded', { kind: input.kind, consumable_kind: consumable.kind })
    return recorded
  }

  /**
   * Records what an order confirmation brought as one undoable restock: catalogue colours join the library first, and
   * prices change only where the order gave them. A filament Spoolman manages, or that would be managed once added, is
   * refused, since its stock is Spoolman's; its spools are queued for the Spoolman bridge to add there instead. An
   * order that arrived by email is resolved in the same transaction as its restock, so neither commits without the other.
   */
  async restockFromOrder(input: OrderRestockInput, identity: Identity, pendingOrderId?: string) {
    await this.requireUsageTracking(identity)
    const current = await this.consumables()
    const added = input.added.filter((item) => !current.some(({ id }) => id === item.id))
    const prospective = [...current, ...added]
    const managed = await this.spoolmanStock(prospective)
    const known = (id: string) => prospective.some((item) => item.id === id && !item.archived)
    if (!input.restocks.every(({ consumableId }) => known(consumableId)) || !input.prices.every(({ consumableId }) => known(consumableId)))
      throw new Response(this.text.usage.unknownConsumable, { status: 400 })
    if (input.restocks.some(({ consumableId }) => managed.has(consumableId)))
      throw new Response(this.text.usage.managedBySpoolman, { status: 409 })
    const spoolman = await this.spoolmanRestocksFor(input.spoolman ?? [], prospective)
    const prices = new Map(input.prices.map(({ consumableId, price }) => [consumableId, price]))
    const changesLibrary = added.length > 0 || prices.size > 0
    const changeLibrary = (items: Consumable[]) => [
      ...items.map((item) => (prices.has(item.id) ? withConsumablePrice(item, prices.get(item.id)!) : item)),
      ...added.filter((item) => !items.some(({ id }) => id === item.id)).map((item) => ({ ...item, archived: undefined })),
    ]
    // The library change is checked before the spools queue and the spools leave the queue if it still fails, so an
    // order refused at any step records nothing and sending it again queues each spool once.
    if (changesLibrary) this.validateInventory('consumables', current, changeLibrary(current), await this.inventoryStores('consumables'))
    if (spoolman.length) {
      const queued = await this.repository.queueSpoolmanRestocks(spoolman, MAX_SPOOLMAN_RESTOCKS)
      if (queued === 'disconnected') throw new Response(this.text.spoolman.restockNotConnected, { status: 409 })
      if (queued === 'full') throw new Response(this.text.spoolman.tooManyRestocks(MAX_SPOOLMAN_RESTOCKS), { status: 409 })
      this.changed('spoolman.restocksChanged')
    }
    const restock = async () => {
      const library = changesLibrary ? await this.changeInventory('consumables', identity, changeLibrary) : current
      const priced = await this.landed(library)
      const drafts = input.restocks.flatMap(({ consumableId, amount }) => {
        const consumable = priced.find(({ id }) => id === consumableId)
        return consumable ? [{ stage: 'stock' as const, kind: 'restock' as const, ...consumed(consumable), amount }] : []
      })
      return pendingOrderId === undefined
        ? await this.appendUsage(drafts, identity)
        : await this.resolvePendingOrder(pendingOrderId, drafts, identity)
    }
    const recorded = await restock().catch(async (error: unknown) => {
      if (spoolman.length) {
        for (const { id } of spoolman) await this.repository.deleteSpoolmanRestock(id)
        this.changed('spoolman.restocksChanged')
      }
      throw error
    })
    this.capture(identity.id, 'order_restock_recorded', {
      vendor: input.vendor,
      source: pendingOrderId === undefined ? 'pasted' : 'forwarded',
      restock_count: input.restocks.length,
      added_count: added.length,
      price_count: prices.size,
      ...(spoolman.length && { spoolman_spool_count: spoolman.length }),
    })
    return { ...recorded, spoolmanSpools: spoolman.length }
  }

  /** Orders read from forwarded emails that wait to be confirmed, newest first; one past its 30 days is gone. */
  async pendingOrders(identity: Identity) {
    await this.requireUsageTracking(identity)
    return await this.repository.listPendingOrders(pendingOrderCutoff(Date.now()))
  }

  /**
   * Keeps an order read from a forwarded confirmation email for someone to confirm; the same message again stores
   * nothing, even once its order was confirmed or discarded. Expired orders go first, so an email forwarded again after
   * its 30 days arrives anew.
   */
  async receivePendingOrder(order: ParsedOrder, messageId: string) {
    const now = Date.now()
    await this.repository.prunePendingOrders(pendingOrderCutoff(now))
    const received = await this.repository.receivePendingOrder({ ...order, id: crypto.randomUUID(), messageId, receivedAt: now })
    if (!received) return false
    this.changed('orders.pendingChanged')
    this.capture('server', 'pending_order_received', { vendor: order.vendor, line_count: order.lines.length })
    return true
  }

  /**
   * Restocks what a pending order brought, as a pasted one would, and resolves it in the same transaction as the
   * restock: of two confirmations only one restocks, and a refused restock leaves the order waiting.
   */
  async confirmPendingOrder(id: string, input: OrderRestockInput, identity: Identity) {
    await this.requireUsageTracking(identity)
    // Checked before anything is written, so a stale order changes neither the library nor the Spoolman queue.
    const order = await this.repository.pendingOrder(id, pendingOrderCutoff(Date.now()))
    if (!order) throw new Response(this.text.usage.pendingOrderNotFound, { status: 404 })
    return await this.restockFromOrder({ ...input, vendor: order.vendor }, identity, id)
  }

  async discardPendingOrder(id: string, identity: Identity) {
    await this.requireUsageTracking(identity)
    await this.resolvePendingOrder(id, [])
  }

  /** Resolves a pending order and records its restock in one transaction; 404 when it is gone or already resolved. */
  private async resolvePendingOrder(id: string, drafts: UsageDraft[], identity?: Identity) {
    const { transactionId, events } = await this.stampUsage(drafts, identity)
    const now = Date.now()
    if (!(await this.repository.resolvePendingOrder(id, pendingOrderCutoff(now), now, events)))
      throw new Response(this.text.usage.pendingOrderNotFound, { status: 404 })
    this.changed('orders.pendingChanged')
    if (events.length) this.changed('usage.recorded')
    return { transactionId: events.length ? transactionId : undefined, events }
  }

  /** One spool to add per spool ordered, each of the Spoolman filament its library filament restocks. */
  private async spoolmanRestocksFor(lines: NonNullable<OrderRestockInput['spoolman']>, consumables: Consumable[]) {
    if (!lines.length) return []
    const { filaments, matches } = await this.spoolmanMatches(consumables)
    const now = Date.now()
    return lines.flatMap(({ consumableId, spools, grams }) => {
      const filament = restockFilament(consumableId, filaments, matches)
      if (!filament) throw new Response(this.text.spoolman.notManaged, { status: 409 })
      return Array.from({ length: spools }, (): SpoolmanRestock => ({
        id: crypto.randomUUID(),
        filamentId: filament.id,
        ...(filament.name && { filamentName: filament.name }),
        ...(grams && { grams }),
        status: 'queued',
        createdAt: now,
        updatedAt: now,
      }))
    })
  }

  /** Spools queued for Spoolman, newest first, with what became of each. */
  async spoolmanRestocks(identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.listSpoolmanRestocks()
  }

  /** The spools the bridge should add to Spoolman next, oldest first. */
  async spoolmanRestocksToAdd() {
    return (await this.repository.listSpoolmanRestocks())
      .filter(({ status }) => status === 'queued')
      .toReversed()
      .slice(0, SPOOLMAN_RESTOCK_BATCH)
  }

  /** Records what the bridge did with a queued spool. */
  async settleSpoolmanRestock(result: SpoolmanRestockResult) {
    if (!(await this.repository.settleSpoolmanRestock(result, Date.now())))
      throw new Response(this.text.spoolman.restockNotFound, { status: 404 })
    this.changed('spoolman.restocksChanged')
    this.capture('server', 'spoolman_spool_added', { added: 'spoolId' in result })
  }

  async retrySpoolmanRestock(id: string, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.retrySpoolmanRestock(id, Date.now())))
      throw new Response(this.text.spoolman.restockNotFound, { status: 404 })
    this.changed('spoolman.restocksChanged')
  }

  async removeSpoolmanRestock(id: string, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.deleteSpoolmanRestock(id))) throw new Response(this.text.spoolman.restockNotFound, { status: 404 })
    this.changed('spoolman.restocksChanged')
  }

  async undoUsage(transactionId: string, identity: Identity) {
    await this.requireUsageTracking(identity)
    const undone = await this.repository.undoUsageTransaction(transactionId, Date.now())
    if (undone === 0) throw new Response(this.text.usage.nothingToUndo, { status: 404 })
    this.changed('usage.undone')
    this.capture(identity.id, 'usage_undone', { event_count: undone })
  }

  async listUsage(filters: UsageFilters, identity: Identity) {
    await this.requireUsageTracking(identity)
    return await this.repository.listUsage(filters)
  }

  /** Prefills from the most recent log window, so the step sheets need not load the whole log. */
  async usagePrefills(identity: Identity) {
    await this.requireUsageTracking(identity)
    return usagePrefills(
      await this.repository.listUsage({ limit: MAX_USAGE_LIST }),
      await this.repository.listInventory('printers'),
      await this.repository.listInventory('equipment'),
    )
  }

  async stockLevels(identity: Identity) {
    await this.requireUsageTracking(identity)
    const consumables = await this.consumables()
    return stockLevels(consumables, await this.repository.stockTotals(), await this.spoolmanStock(consumables))
  }

  /** The workspace's Spoolman connection and each filament it sent, with the library filament it counts towards. */
  async spoolman(identity: Identity) {
    this.requireAdmin(identity)
    const connection = await this.repository.spoolmanConnection()
    const links = await this.repository.listSpoolmanLinks()
    const consumables = await this.consumables()
    const { filaments, matches } = await this.spoolmanMatches(consumables)
    // What matching alone would choose, so a filament linked by hand still shows what automatic would mean.
    const automatic = matchSpoolmanFilaments(filaments, consumables, [], SPOOLMAN_CATALOGUE)
    return {
      ...(connection && { connection }),
      restocks: await this.repository.listSpoolmanRestocks(),
      filaments: filaments.map((filament) => {
        const link = links.find(({ filamentId }) => filamentId === filament.id)
        const match = matches.get(filament.id)
        const automaticId = automatic.get(filament.id)?.consumableId
        return {
          ...filament,
          choice: !link ? ('auto' as const) : (link.consumableId ?? ('none' as const)),
          ...(match && { match }),
          ...(automaticId && { automatic: automaticId }),
        }
      }),
    }
  }

  /** A workspace inventory list, for admins and the API tokens that act as one. */
  async inventory<Kind extends InventoryKind>(kind: Kind, identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.listInventory(kind)
  }

  async listApiTokens(identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.listApiTokens()
  }

  /**
   * Stores the hash of a new API token, which acts as the admin who creates it, or only as a slicer worker for an estimate
   * token; the secret itself is never stored.
   */
  async createApiToken(input: { name: string; scope: ApiTokenScope }, tokenHash: string, identity: Identity) {
    this.requireAdmin(identity)
    // A token outlives the session that made it, so impersonating an admin must not leave one behind in their name.
    if (identity.impersonatedBy) throw new Response(this.text.api.impersonating, { status: 403 })
    const name = apiTokenName(input.name)
    if (!name) throw new Response(this.text.api.invalidTokenName, { status: 400 })
    const id = crypto.randomUUID()
    if (
      !(await this.repository.createApiToken(
        { id, name, scope: input.scope, tokenHash, createdBy: identity.id },
        Date.now(),
        MAX_API_TOKENS,
      ))
    )
      throw new Response(this.text.api.tooManyTokens(MAX_API_TOKENS), { status: 409 })
    this.changed('settings.changed')
    this.capture(identity.id, 'api_token_created', { scope: input.scope })
    return { id }
  }

  async revokeApiToken(id: string, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.revokeApiToken(id))) throw new Response(this.text.api.tokenNotFound, { status: 404 })
    this.changed('settings.changed')
    this.capture(identity.id, 'api_token_revoked', {})
  }

  /** Records that an API call finished, by its route and status alone. */
  apiRequestCompleted(identity: Identity, endpoint: string, status: number) {
    this.capture(identity.id, 'api_request_completed', { endpoint, status })
  }

  /**
   * Claims the next request for a slicer worker (see `nextEstimateClaim`): a fresh claim with a lease, and the preset
   * whose profiles it is sliced with. Undefined when nothing needs estimating. Claims that ran out of attempts on the
   * way are given up as `abandoned`.
   */
  async claimEstimate(identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    const now = Date.now()
    const { job, preset, abandoned } = await this.repository.claimEstimateJob(
      (candidates, presets, printers) =>
        nextEstimateClaim(candidates, presets, new Map(printers.map((printer) => [printer.id, printer.printType])), now),
      { id: crypto.randomUUID(), claimedAt: now, leaseExpiresAt: now + ESTIMATE_LEASE_MS },
    )
    if (abandoned) this.changed('estimate.changed')
    return job && preset ? { job, preset } : undefined
  }

  /**
   * What a slicer worker estimates next, as the claim it reads: a visitor's upload to the public form first while slicer
   * quotes are on (see `claimGuestEstimate`), since a visitor waits on it, then a request (see `claimEstimate`).
   */
  async claimEstimateWork(identity: Identity): Promise<{ claim: WorkerClaim; preset: QuotingPreset } | undefined> {
    const guest = await this.claimGuestEstimate(identity)
    if (guest) return guest
    const claimed = await this.claimEstimate(identity)
    if (!claimed) return undefined
    const { job, preset } = claimed
    const format = modelFormat(job.modelPath) as WorkerClaim['format']
    return { claim: { id: job.id, attempts: job.attempts, leaseExpiresAt: job.leaseExpiresAt, format }, preset }
  }

  /**
   * Claims the next visitor's upload to estimate for its public quote (see `nextGuestEstimateClaim`), while slicer quotes
   * are on: its claim's lease ends when the form stops waiting for it. Undefined when no visitor waits on one.
   */
  async claimGuestEstimate(identity: Identity): Promise<{ claim: WorkerClaim; preset: QuotingPreset } | undefined> {
    requireEstimateWorker(identity, this.text.access.forbidden)
    if (!(await this.guestEstimatesOpen())) return undefined
    const now = Date.now()
    const claimed = await this.repository.claimGuestEstimate((estimates, presets) => nextGuestEstimateClaim(estimates, presets, now), {
      id: guestClaimId(),
      claimedAt: now,
      requestedSince: now - SLICER_QUOTE_WAIT_MS,
    })
    const format = claimed && guestEstimateFormat(claimed.fileName)
    const { claimId, leaseExpiresAt } = claimed?.estimate ?? {}
    if (!claimed || !format || claimId === undefined || leaseExpiresAt === undefined) return undefined
    return { claim: { id: claimId, attempts: claimed.estimate.attempts, leaseExpiresAt, format }, preset: claimed.preset }
  }

  /** The guest upload a claim estimates, while the claim still holds it. */
  async guestEstimateUpload(claimId: string, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    const held = await this.repository.guestEstimateClaim(claimId, Date.now())
    this.heldGuestEstimateClaim(held?.estimate, held ?? { presets: [] })
    await this.requireGuestEstimatesOpen()
    return held!.estimate.uploadId
  }

  /** Stores a worker's estimate of a guest upload for its claim, refused as `completeEstimate` refuses a request's. */
  async completeGuestEstimate(claimId: string, result: EstimateResult, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    return await this.finishGuestEstimate(claimId, (estimate) => {
      if (result.presetDigest !== estimate.presetDigest) throw new Response(this.text.api.estimateDigestMismatch, { status: 409 })
      return { status: 'done', seconds: result.seconds, grams: result.grams, engineVersion: result.engineVersion, completedAt: Date.now() }
    })
  }

  /** Stores why a worker could not estimate a guest upload; its quote then comes from geometry. */
  async failGuestEstimate(claimId: string, failure: EstimateFailure, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    return await this.finishGuestEstimate(claimId, () => ({
      status: 'failed',
      failureCode: failure.code,
      failureDetail: failure.detail,
      engineVersion: failure.engineVersion,
      completedAt: Date.now(),
    }))
  }

  private async finishGuestEstimate(claimId: string, outcome: (estimate: GuestEstimate) => EstimateOutcome) {
    await this.requireGuestEstimatesOpen()
    const stored = await this.repository.finishGuestEstimate(claimId, Date.now(), (estimate, current) =>
      outcome(this.heldGuestEstimateClaim(estimate, current)),
    )
    if (!stored) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
    return { ...stored, id: claimId }
  }

  /**
   * Whether visitors' uploads may go to the slicer worker now: slicer quotes are on and the public form is open with its
   * prices. Read at the claim, the download, and the outcome, so turning either off takes back a claim already made.
   */
  private async guestEstimatesOpen() {
    return (await this.slicerQuoteSettingsStored()).enabled && Boolean((await openRequestForm(this.repository))?.quotes)
  }

  private async requireGuestEstimatesOpen() {
    if (!(await this.guestEstimatesOpen())) throw new Response(this.text.api.estimateStale, { status: 409 })
  }

  /**
   * The guest estimate a claim holds, while it still may price a quote: its lease holds, its upload is still held, and it
   * was asked for with the preset that prices public quotes now. Throws the `Response` that says why not otherwise.
   */
  private heldGuestEstimateClaim(
    estimate: GuestEstimate | undefined,
    current: { fileName?: string; presets: QuotingPreset[] },
  ): GuestEstimate {
    if (!estimate) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
    if (estimate.status !== 'claimed') throw new Response(this.text.api.estimateJobFinished, { status: 409 })
    if (estimate.leaseExpiresAt === undefined || estimate.leaseExpiresAt <= Date.now())
      throw new Response(this.text.api.estimateLeaseExpired, { status: 409 })
    if (current.fileName === undefined) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
    if (!guestEstimateIsCurrent(estimate, current.presets)) throw new Response(this.text.api.estimateStale, { status: 409 })
    return estimate
  }

  /** The model asset a claim slices, while the claim still holds its request. */
  async estimateModel(jobId: string, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    const claimed = await this.repository.estimateJob(jobId)
    if (!claimed) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
    this.heldEstimateClaim(claimed.job, claimed.current)
    return claimed.job.modelPath
  }

  /**
   * Stores a worker's estimate for its claim. A claim that was superseded is gone; one whose lease ran out, or whose
   * request was archived or would now be estimated with another model or preset, is refused, and the next claim takes
   * the request again with what it has now.
   */
  async completeEstimate(jobId: string, result: EstimateResult, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    const job = await this.finishEstimate(jobId, (claimed) => {
      if (result.presetDigest !== claimed.presetDigest) throw new Response(this.text.api.estimateDigestMismatch, { status: 409 })
      return { status: 'done', seconds: result.seconds, grams: result.grams, engineVersion: result.engineVersion, completedAt: Date.now() }
    })
    this.capture(identity.id, 'slicer_estimate_completed', { engine: job.engine, attempt_count: job.attempts })
    return job
  }

  /** Stores why a worker could not estimate its claim; final for that model and preset, as a result is. */
  async failEstimate(jobId: string, failure: EstimateFailure, identity: Identity) {
    requireEstimateWorker(identity, this.text.access.forbidden)
    return await this.finishEstimate(jobId, () => ({
      status: 'failed',
      failureCode: failure.code,
      failureDetail: failure.detail,
      engineVersion: failure.engineVersion,
      completedAt: Date.now(),
    }))
  }

  private async finishEstimate(jobId: string, outcome: (job: EstimateJob) => EstimateOutcome) {
    let engine: SlicerEngine | undefined
    const stored = await this.repository.finishEstimateJob(jobId, (job, current) => {
      if (!job) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
      engine = this.heldEstimateClaim(job, current).engine
      return outcome(job)
    })
    if (!stored || !engine) throw new Response(this.text.api.estimateJobNotFound, { status: 404 })
    this.changed('estimate.changed')
    return { ...stored, engine }
  }

  /**
   * The preset a claim slices with, while the claim still holds its request: it is the request's latest, its lease
   * holds, and a new claim would pick the same model and preset. Throws the `Response` that says why not otherwise.
   */
  private heldEstimateClaim(job: EstimateJob, current: EstimateJobState) {
    if (job.status !== 'claimed') throw new Response(this.text.api.estimateJobFinished, { status: 409 })
    if (job.leaseExpiresAt <= Date.now()) throw new Response(this.text.api.estimateLeaseExpired, { status: 409 })
    const printTypes = new Map(current.printers.map((printer) => [printer.id, printer.printType]))
    const target = current.request && estimateTarget(current.request, current.presets, printTypes)
    if (!target || !estimateIsCurrent(job, target)) throw new Response(this.text.api.estimateStale, { status: 409 })
    return target.preset
  }

  /** Records an MCP tool call by the tool's name, how it ended, and how long it took; `refused` is an answer the caller can act on. */
  mcpToolCalled(identity: Identity, tool: string, { outcome, durationMs }: { outcome: string; durationMs: number }) {
    this.capture(identity.id, 'mcp_tool_called', { tool, outcome, duration_ms: Math.round(durationMs) })
  }

  /** Starts or replaces the workspace's connection with the hash of a new token; the old token stops working at once. */
  async connectSpoolman(tokenHash: string, identity: Identity) {
    this.requireAdmin(identity)
    const replaced = Boolean(await this.repository.spoolmanConnection())
    await this.repository.connectSpoolman(tokenHash, Date.now())
    this.changed('settings.changed')
    this.capture(identity.id, 'spoolman_token_created', { replaced })
  }

  /** Revokes the token and forgets the spools, so stock goes back to what STL Quest records. */
  async disconnectSpoolman(identity: Identity) {
    this.requireAdmin(identity)
    await this.repository.disconnectSpoolman()
    this.changed('settings.changed')
    this.capture(identity.id, 'spoolman_disconnected', {})
  }

  /** The workspace's webhook endpoints, without their secrets. */
  async webhookEndpoints(identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.listWebhookEndpoints()
  }

  /**
   * Adds an endpoint and returns it with its signing secret. `prepare` checks the URL and events and makes the
   * encrypted secret on the server; it runs only once the caller is known to be an admin. The endpoint limit is checked
   * under the workspace lock, so two admins saving at once cannot pass it.
   */
  async createWebhookEndpoint(
    prepare: () => { endpoint: NewWebhookEndpoint; secret: string },
    identity: Identity,
  ): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
    this.requireAdmin(identity)
    const { endpoint, secret } = prepare()
    if (!(await this.repository.createWebhookEndpoint(endpoint, Date.now())))
      throw new Response(this.text.webhooks.tooMany(MAX_WEBHOOK_ENDPOINTS), { status: 409 })
    const created = (await this.repository.listWebhookEndpoints()).find(({ id }) => id === endpoint.id)
    if (!created) throw new Response(this.text.webhooks.notFound, { status: 404 })
    this.changed('settings.changed')
    this.capture(identity.id, 'webhook_endpoint_created', { event_count: endpoint.events.length })
    return { endpoint: created, secret }
  }

  /** Changes the events an endpoint wants or its switch; switching it on clears an automatic switch-off. */
  async updateWebhookEndpoint(id: string, changes: { events?: readonly WebhookEventType[]; enabled?: boolean }, identity: Identity) {
    this.requireAdmin(identity)
    const update: { events?: WebhookEventType[]; enabled?: boolean } = {}
    if (changes.events !== undefined) {
      const events = webhookEventSelection(changes.events)
      if (!events) throw new Response(this.text.webhooks.noEvents, { status: 400 })
      update.events = events
    }
    if (changes.enabled !== undefined) update.enabled = changes.enabled
    if (!(await this.repository.updateWebhookEndpoint(id, update, Date.now())))
      throw new Response(this.text.webhooks.notFound, { status: 404 })
    this.changed('settings.changed')
    this.capture(identity.id, 'webhook_endpoint_updated', {
      ...(update.enabled === undefined ? {} : { enabled: update.enabled }),
      ...(update.events ? { event_count: update.events.length } : {}),
    })
  }

  /** Deletes an endpoint and its delivery log; deliveries still waiting are never sent. */
  async deleteWebhookEndpoint(id: string, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.deleteWebhookEndpoint(id))) throw new Response(this.text.webhooks.notFound, { status: 404 })
    this.changed('settings.changed')
    this.capture(identity.id, 'webhook_endpoint_deleted', {})
  }

  /** An endpoint's delivery log: its newest deliveries, kept for 30 days. */
  async webhookDeliveries(endpointId: string, identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.listWebhookDeliveries(endpointId, WEBHOOK_DELIVERY_LOG_LIMIT)
  }

  /** Queues the test event for one endpoint; the delivery sweep sends it within seconds and the log shows how it went. */
  async sendWebhookTestEvent(endpointId: string, identity: Identity) {
    this.requireAdmin(identity)
    const endpoint = (await this.repository.listWebhookEndpoints()).find(({ id }) => id === endpointId)
    if (!endpoint) throw new Response(this.text.webhooks.notFound, { status: 404 })
    if (!(await this.repository.queueWebhookTestEvent(endpointId, webhookTestData(endpointId), Date.now())))
      throw new Response(this.text.webhooks.switchedOff, { status: 409 })
  }

  /** Sends a failed delivery again from its first attempt, with the same `id` so a receiver can still dedupe. */
  async resendWebhookDelivery(id: string, identity: Identity) {
    this.requireAdmin(identity)
    if (!(await this.repository.resendWebhookDelivery(id, Date.now()))) throw new Response(this.text.webhooks.notFailed, { status: 409 })
  }

  /** Links a Spoolman filament to a library filament by its ID, to none with `none`, or back to matching with `auto`. */
  async linkSpoolmanFilament(input: { filamentId: number; choice: string }, identity: Identity) {
    this.requireAdmin(identity)
    const { choice } = input
    if (choice !== 'auto' && choice !== 'none' && !consumablesOfKind(await this.consumables(), 'filament').some(({ id }) => id === choice))
      throw new Response(this.text.usage.unknownConsumable, { status: 400 })
    await this.repository.setSpoolmanLink(
      input.filamentId,
      choice === 'auto' ? undefined : { consumableId: choice === 'none' ? null : choice },
      Date.now(),
    )
    this.changed('inventory.changed')
    this.capture(identity.id, 'spoolman_filament_linked', { choice: choice === 'auto' || choice === 'none' ? choice : 'filament' })
  }

  /** Applies spools Spoolman sent with the workspace's token. */
  async receiveSpoolman(change: SpoolmanChange) {
    if ('replace' in change && change.replace.length > MAX_SPOOLMAN_SPOOLS)
      throw new Response(this.text.spoolman.tooManySpools(MAX_SPOOLMAN_SPOOLS), { status: 413 })
    const result = await this.repository.receiveSpoolman(change, Date.now(), MAX_SPOOLMAN_SPOOLS)
    if (!result.received) {
      if (result.full) throw new Response(this.text.spoolman.tooManySpools(MAX_SPOOLMAN_SPOOLS), { status: 413 })
      throw new Response(this.text.spoolman.notConnected, { status: 401 })
    }
    this.changed('spoolman.received')
    if (result.first) {
      const { filaments, matches } = await this.spoolmanMatches(await this.consumables())
      this.capture('server', 'spoolman_first_received', {
        filament_count: filaments.length,
        matched_count: matches.size,
        spool_count: filaments.reduce((total, filament) => total + filament.spools, 0),
      })
    }
  }

  /** How far through its life each printer and its wear parts are, from the whole log rather than one capped list of it. */
  async printerLifetimes(identity: Identity) {
    await this.requireUsageTracking(identity)
    const runs = printerRunCounts(await this.repository.listPrintJobs())
    return printerLifetimes(
      await this.repository.maintenanceTotals(),
      await this.repository.listInventory('printers'),
      await this.consumables(),
    ).map((lifetime) => {
      const counted = runs.find(({ printerId }) => printerId === lifetime.printerId)
      return counted ? { ...lifetime, runs: counted } : lifetime
    })
  }

  /** How much of each consumable goes per day at its recent rate, for those whose stock log is long enough to say. */
  async dailyUse(identity: Identity): Promise<Record<string, number>> {
    await this.requireUsageTracking(identity)
    const now = Date.now()
    const uses = await this.repository.recentStockUse(now - USAGE_RATE_DAYS * 86_400_000)
    return Object.fromEntries(
      (await this.consumables()).flatMap((consumable) => {
        const rate = dailyUse(consumable, uses, now)
        return rate === undefined ? [] : [[consumable.id, rate]]
      }),
    )
  }

  /** Each charged print's whole-life cost and finish, so profit counts it once, against everything it used. */
  async chargedPrints(identity: Identity) {
    await this.requireUsageTracking(identity)
    return await this.repository.chargedPrints((await this.rates()).currency)
  }

  /**
   * The production report for a period and for the one of the same length before it, read from every print created or
   * moved since the earlier one began (see core/report). Usage tracking off leaves its printers idle and its spend nil.
   */
  async productionReport(identity: Identity, period: SpendPeriod) {
    this.requireAdmin(identity)
    const previous = previousPeriod(period)
    const rates = await this.rates()
    const changes = await this.repository.copyStageHistory(previous.from)
    const moved = new Set(changes.map((change) => change.requestId))
    const requests = (await this.repository.listRequests()).filter((request) => moved.has(request.id) || request.createdAt >= previous.from)
    const printers = await this.repository.listInventory('printers')
    const pricing: ValuePricing | undefined =
      (await this.repository.getSetting(PRICE_CALCULATOR_SETTING)) === undefined
        ? undefined
        : {
            rates,
            printers,
            consumables: await this.pricedConsumables(),
            equipment: await this.repository.listInventory('equipment'),
            printerRuns: printerRunCounts(await this.repository.listPrintJobs()),
            calibration: await this.calibration(rates, await this.consumables()),
          }
    const input: ReportInput = {
      requests: requests.map((request) => ({
        id: request.id,
        createdAt: request.createdAt,
        source: 'board',
        counts: request.counts,
        value: copyValue(request, rates.currency, pricing),
      })),
      changes,
      usage: await this.usageBetween(previous.from, period.to),
      printers: printers.map(({ id, name, archived }) => ({ id, name, archived: Boolean(archived) })),
      consumables: await this.consumables(),
      currency: rates.currency,
      logStartedAt: await this.repository.copyStageLogStart(),
      usageTracked: await storedUsageTracking(this.repository),
    }
    return { currency: rates.currency, current: productionReport(input, period), previous: productionReport(input, previous) }
  }

  /** Every live usage event from `from` until `to`, read a capped page at a time, newest first. */
  private async usageBetween(from: number, to: number) {
    const events = new Map<string, UsageEvent>()
    for (let before = to; ;) {
      const page = await this.repository.listUsage({ from, to: before })
      const known = events.size
      for (const event of page) events.set(event.id, event)
      const oldest = page.at(-1)
      if (page.length < MAX_USAGE_LIST || !oldest || events.size === known) return [...events.values()]
      before = oldest.createdAt + 1
    }
  }

  /** What filling in past prints would record, so the spend overview can offer it. */
  async usageBackfillPreview(identity: Identity) {
    await this.requireUsageTracking(identity)
    return backfillSummary(await this.pastPrintUsage())
  }

  /** Fills in every past print without usage from its estimate, as one transaction that undoes the whole fill. */
  async backfillUsage(identity: Identity): Promise<UsageBackfillSummary & { transactionId?: string }> {
    await this.requireUsageTracking(identity)
    const prints = await this.pastPrintUsage()
    const { transactionId, events } = await this.stampUsage(
      prints.flatMap(({ usedAt, drafts }) => drafts.map((draft) => ({ ...draft, createdAt: usedAt }))),
      identity,
    )
    const appended = new Set((await this.repository.appendUsageBackfill(events)).map(({ requestId }) => requestId))
    const summary = backfillSummary(prints.filter(({ requestId }) => appended.has(requestId)))
    if (summary.events === 0) return summary
    this.changed('usage.recorded')
    this.capture(identity.id, 'usage_backfilled', { print_count: summary.prints, copy_count: summary.copies, event_count: summary.events })
    return { ...summary, transactionId }
  }

  /** The workspace's plates, newest first, each print with what matching and splitting a slicer file need. */
  async listPlates(identity: Identity) {
    await this.requireUsageTracking(identity)
    const requests = new Map((await this.repository.listRequests()).map((request) => [request.id, request]))
    const printers = await this.repository.listInventory('printers')
    const estimates = await this.estimateBasis()
    const jobs = await this.repository.listPrintJobs()
    const plates = await this.repository.listPlates()
    const uses = await this.repository.plateMaterialUse(plates.flatMap(({ recording }) => (recording ? [recording.transactionId] : [])))
    const consumables = await this.repository.listInventory('consumables')
    return plates.map((plate) => {
      const print = jobs.find(({ plateId }) => plateId === plate.id)
      const sliced = print && slicedFileNote(print)
      const printTypes = unique(
        plate.items.map(({ requestId }) => {
          const request = requests.get(requestId)
          return request && (printers.find(({ id }) => id === request.printerId)?.printType ?? request.requestedPrintType)
        }),
      )
      const printType =
        printers.find(({ id }) => id === plate.printerId)?.printType ?? (printTypes.length === 1 ? printTypes[0] : undefined)
      const recording = plate.recording && {
        ...plate.recording,
        materials: plateMaterialTotals(
          uses.filter(({ transactionId }) => transactionId === plate.recording!.transactionId),
          consumables,
        ),
      }
      return {
        ...plate,
        recording,
        ...(printType && { printType }),
        ...(print && {
          print: { outcome: print.outcome, receivedAt: print.receivedAt, ...(sliced && { sliced }) },
        }),
        items: plate.items.map((item) => {
          const request = requests.get(item.requestId)
          const estimate = request && this.platePrintEstimate(request, printType, printers, estimates)
          return {
            ...item,
            name: request?.name ?? '',
            ...(request?.number && { number: request.number }),
            ...(request?.fileName && { fileName: request.fileName }),
            ...(request?.modelVolumeMm3 && { volumeMm3: request.modelVolumeMm3 }),
            ...(estimate && { estimatedMaterial: estimate }),
          }
        }),
      }
    })
  }

  /**
   * The models on a plate, each named by its request's tag, for building the one file a slicer opens the plate from;
   * prints without a model, or whose CAD model has no tessellated mesh yet, are left out and counted.
   */
  async plateModels(plateId: string, identity: Pick<Identity, 'role'>) {
    await this.requireUsageTracking(identity)
    const plate = (await this.repository.listPlates()).find(({ id }) => id === plateId)
    if (!plate) throw new Response(this.text.plates.notFound, { status: 404 })
    const models: { requestId: string; name: string; path: string; copies: number; updatedAt: number }[] = []
    for (const { requestId, copies } of plate.items) {
      const request = await this.repository.getRequest(requestId)
      const meshPath = request && requestMeshPath(request)
      if (meshPath && request.fileName)
        models.push({
          requestId,
          name: taggedFileName(request.number, request.fileName),
          path: meshPath,
          copies,
          updatedAt: request.updatedAt,
        })
    }
    if (!models.length) throw new Response(this.text.plates.noModels, { status: 409 })
    return { plate: { number: plate.number }, models, skipped: plate.items.length - models.length }
  }

  /**
   * Puts selected copies on a plate. Copies not past Printing start a run on the printer, which moves them there
   * together; copies all past it record a run that already happened.
   */
  async createPlate(input: { printerId?: string; otherStuff: boolean; items: PlateCopies[] }, identity: Identity) {
    await this.requireUsageTracking(identity)
    const start = plateStart(input.items)
    if (
      !start ||
      start.items.length > MAX_PLATE_PRINTS ||
      new Set(input.items.map(({ requestId, status }) => `${requestId}\0${status}`)).size !== input.items.length
    )
      throw new Response(this.text.plates.invalid, { status: 400 })
    const printers = await this.repository.listInventory('printers')
    const printer = input.printerId ? printers.find(({ id }) => id === input.printerId) : undefined
    if (input.printerId && (!printer || printer.archived)) throw new Response(this.text.request.unknownPrinter, { status: 400 })
    if (start.stage && !printer) throw new Response(this.text.plates.printerNeeded, { status: 400 })
    const requests = new Map<string, PrintRequest>()
    for (const item of input.items) {
      const request = requests.get(item.requestId) ?? (await this.repository.getRequest(item.requestId))
      if (!request) throw new Response(this.text.access.notFound, { status: 404 })
      requests.set(request.id, request)
      if (!Number.isInteger(item.copies) || item.copies < 1 || (request.counts[item.status] ?? 0) < item.copies)
        throw new Response(this.text.plates.invalid, { status: 400 })
      const printType = printers.find(({ id }) => id === request.printerId)?.printType ?? request.requestedPrintType
      if (printer && printType && printType !== printer.printType) throw new Response(this.text.usage.materialMismatch, { status: 400 })
    }
    if (start.stage) {
      // Copies already printing join only if no other running plate holds them.
      const plates = await this.repository.listPlates()
      const joined = input.items
        .filter(({ status }) => status === start.stage)
        .map(({ requestId, status, copies }) => ({ id: requestId, from: status, count: copies }))
      const taken = plateBrokenBy(plates, [...start.moves, ...joined], (id) => requests.get(id)?.counts)
      if (taken) throw new Response(this.text.plates.onRunningPlate(taken.number), { status: 409 })
      if ([...requests.values()].some(({ filePath }) => filePath) && start.moves.length > 0) await this.assertAssetsMutable()
    }
    const createdAt = Date.now()
    const plate = await this.repository.createPlate(
      {
        id: crypto.randomUUID(),
        ...(printer && { printerId: printer.id }),
        otherStuff: input.otherStuff,
        items: start.items,
        ...(start.stage && { stage: start.stage }),
        createdAt,
      },
      start.moves.map((move) => ({ ...move, filePath: requests.get(move.id)?.filePath, movedAt: createdAt })),
    )
    this.changed('plate.changed')
    if (start.moves.length > 0) {
      this.changed('request.copiesMoved')
      await this.notifyReady(
        start.moves.map(({ id, to, count }) => ({ request: requests.get(id)!, to, count })),
        identity,
      )
    }
    this.capture(identity.id, 'plate_created', {
      print_count: start.items.length,
      copy_count: start.items.reduce((total, item) => total + item.copies, 0),
      has_printer: Boolean(printer),
      other_stuff: input.otherStuff,
      started: Boolean(start.stage),
    })
    return plate
  }

  /** Moves a running plate's copies together; it keeps running in Finishing, and its run ends anywhere else. */
  async movePlate(id: string, to: string, identity: Identity) {
    await this.requireUsageTracking(identity)
    statusById(to)
    const plate = (await this.repository.listPlates()).find((candidate) => candidate.id === id)
    if (!plate) throw new Response(this.text.plates.notFound, { status: 404 })
    if (!plate.stage || plate.stage === to) throw new Response(this.text.request.invalidGroupMove, { status: 409 })
    const from = plate.stage
    const requests = new Map(
      (await Promise.all(plate.items.map(({ requestId }) => this.repository.getRequest(requestId)))).flatMap((request) =>
        request ? [[request.id, request] as const] : [],
      ),
    )
    const { moves, stage } = plateMoves(plate, to, (requestId) => requests.get(requestId)?.counts)
    if (moves.some(({ id: requestId }) => requests.get(requestId)?.filePath)) await this.assertAssetsMutable()
    const movedAt = Date.now()
    await this.repository.movePlate(
      plate.id,
      moves.map((move) => ({ ...move, filePath: requests.get(move.id)?.filePath, movedAt })),
      stage,
      movedAt,
    )
    this.changed('plate.changed')
    this.changed('request.copiesMoved')
    await this.notifyReady(
      moves.flatMap((move) => {
        const request = requests.get(move.id)
        return request ? [{ request, to, count: move.count }] : []
      }),
      identity,
    )
    this.capture(identity.id, 'plate_moved', {
      from_status: from,
      to_status: to,
      print_count: moves.length,
      copy_count: moves.reduce((total, move) => total + move.count, 0),
    })
  }

  /** Switches usage tracking; switching it off ends every plate run, since copies then move without their plates. */
  async setUsageTracking(enabled: boolean, identity: Identity) {
    this.requireAdmin(identity)
    await this.repository.setSetting(USAGE_TRACKING_SETTING, enabled)
    if (!enabled && (await this.repository.endPlateRuns(Date.now()))) this.changed('plate.changed')
  }

  /** A running plate's prints print on its printer, so none of them may be put on another. */
  private async assertPlatePrintersKept(ids: string[], printerId: string | undefined) {
    if (!(await storedUsageTracking(this.repository))) return
    const plate = (await this.repository.listPlates()).find(
      (candidate) =>
        candidate.stage && candidate.printerId !== printerId && candidate.items.some(({ requestId }) => ids.includes(requestId)),
    )
    if (plate) throw new Response(this.text.plates.onRunningPlate(plate.number), { status: 409 })
  }

  /** Copies a running plate holds move only with it, so a single move, group move, or delete may not take them. */
  private async assertPlatesKept(moves: { id: string; from: string; count: number }[]) {
    if (!(await storedUsageTracking(this.repository))) return
    const plates = (await this.repository.listPlates()).filter(({ stage }) => stage)
    if (plates.length === 0) return
    const requests = new Map<string, PrintRequest>()
    for (const id of unique(moves.map((move) => move.id))) {
      const request = await this.repository.getRequest(id)
      if (request) requests.set(id, request)
    }
    const broken = plateBrokenBy(plates, moves, (id) => requests.get(id)?.counts)
    if (broken) throw new Response(this.text.plates.onRunningPlate(broken.number), { status: 409 })
  }

  async deletePlate(id: string, identity: Identity) {
    await this.requireUsageTracking(identity)
    if (!(await this.repository.deletePlate(id, Date.now()))) throw new Response(this.text.plates.notFound, { status: 404 })
    this.changed('plate.changed')
    this.capture(identity.id, 'plate_deleted', {})
  }

  /**
   * Records what the plate used from the slicer, replacing anything it recorded before: the split goes to its prints as
   * measured usage that counts against stock, and replaces their printing usage from the step sheet or a fill-in.
   */
  async recordPlate(input: PlateRecordInput, identity: Identity) {
    await this.requireUsageTracking(identity)
    const plate = (await this.repository.listPlates()).find(({ id }) => id === input.plateId)
    if (!plate) throw new Response(this.text.plates.notFound, { status: 404 })
    this.validatePlateRecord(input, plate)
    const printType = await this.platePrintType(plate)
    // Slicer files weigh filament per object; a resin slicer's summary is typed in as totals.
    if (isMeasured(input) && printType === 'resin') throw new Response(this.text.plates.invalid, { status: 400 })
    if (
      !isMeasured(input) &&
      plateTotalsProblem(
        input.materials.map((material, slot) => ({ material, amount: input.totals[slot] })),
        await this.consumables(),
        printType,
      )
    )
      throw new Response(this.text.plates.invalid, { status: 400 })
    const materials = await this.plateMaterials(input.materials, printType, identity)
    const { split, recorded } = await this.recordPlateUsage(
      plate,
      printType,
      input,
      input.minutes,
      materials,
      isMeasured(input) ? 'file' : 'totals',
      identity,
    )
    if (!recorded) throw new Response(this.text.plates.notFound, { status: 404 })
    const replaced = Boolean(plate.recording)
    this.changed('usage.recorded')
    this.capture(identity.id, 'plate_recorded', {
      source: recorded.recording?.source,
      method: split.method,
      print_count: plate.items.length,
      filament_count: materials.length,
      object_count: isMeasured(input) ? input.objects.length : 0,
      matched_count: isMeasured(input) ? input.objects.filter((object) => object.requestId).length : 0,
      has_other: split.other.amounts.some((amount) => amount > 0),
      replaced,
    })
    return { plate: recorded, transactionId: recorded.recording!.transactionId }
  }

  /** The print type a plate's material is in: its printer's, else the one its prints share. */
  private async platePrintType(plate: Plate) {
    const printers = await this.repository.listInventory('printers')
    const printer = printers.find(({ id }) => id === plate.printerId)
    const requests = await Promise.all(plate.items.map(({ requestId }) => this.repository.getRequest(requestId)))
    const printTypes = unique(
      requests.map((request) => request && (printers.find(({ id }) => id === request.printerId)?.printType ?? request.requestedPrintType)),
    )
    const printType = printer?.printType ?? (printTypes.length === 1 ? printTypes[0] : undefined)
    if (!printType) throw new Response(this.text.plates.printTypeUnknown, { status: 400 })
    return printType
  }

  /** How a plate's material and time split across its prints, and the usage that split records. */
  private async plateRunUsage(
    plate: Plate,
    printType: PrintType,
    input: PlateMeasured | PlateTotals,
    minutes: number,
    materials: Consumable[],
    {
      byRecording = false,
      items = plate.items,
      skipped = [],
    }: {
      /** Weighs the prints by what the plate's slicer file measured for them, when it was recorded from one. */
      byRecording?: boolean
      /** The prints the run printed, which keeps copies its skipped objects sent back. */
      items?: PlateItem[]
      /** Copies skipped on the printer, whose share is recorded as failed. */
      skipped?: SkippedPrint[]
    } = {},
  ) {
    const printers = await this.repository.listInventory('printers')
    const printer = printers.find(({ id }) => id === plate.printerId)
    const requests = await Promise.all(items.map(({ requestId }) => this.repository.getRequest(requestId)))
    const estimates = await this.estimateBasis()
    const rates = estimates.settings
    const measured = byRecording && plate.recording?.method === 'measured'
    const split = splitPlate(
      input,
      minutes,
      items.map((item, index) => {
        const request = requests[index]
        const estimate = request && this.platePrintEstimate(request, printType, printers, estimates)
        return {
          requestId: item.requestId,
          copies: item.copies,
          ...(measured && item.amount && { measuredAmount: item.amount }),
          ...(request?.modelVolumeMm3 && { volumeMm3: request.modelVolumeMm3 }),
          ...(estimate && { estimatedMaterial: estimate }),
        }
      }),
      Math.max(1, materials.length),
    )
    return {
      calibration: estimates.calibration,
      split: splitWithSkips(split, skipped),
      drafts: plateUsageDrafts(splitWithSkips(split, skipped), {
        plateId: plate.id,
        rates,
        printer,
        materials: await this.landed(materials),
        consumables: await this.pricedConsumables(),
      }),
    }
  }

  /** Records a plate's split usage as its recording, replacing what it recorded before and the printing steps it covers. */
  private async recordPlateUsage(
    plate: Plate,
    printType: PrintType,
    input: PlateMeasured | PlateTotals,
    minutes: number,
    materials: Consumable[],
    source: PlateRecording['source'],
    identity?: Identity,
    when?: (current: Plate) => boolean,
    run?: PrintRun,
    printJobId?: string,
  ) {
    const { calibration, split, drafts } = await this.plateRunUsage(plate, printType, input, minutes, materials, run)
    const { transactionId, events } = await this.stampUsage(drafts, identity)
    const at = Date.now()
    const recorded = await this.repository.recordPlate(
      plate.id,
      at,
      (current, printing) => ({
        recording: {
          transactionId,
          source,
          method: split.method,
          unit: printType === 'resin' ? 'ml' : 'g',
          minutes,
          otherAmount: split.other.amounts.reduce((total, amount) => total + amount, 0),
          overheadAmount: split.overhead,
          recordedAt: at,
        },
        // Skipped copies leave the plate, so a print with copies printed keeps their share, and one wholly skipped its failed share.
        items: split.prints
          .filter((print, _, prints) => !print.failed || !prints.some((other) => other.requestId === print.requestId && !other.failed))
          .map(({ requestId, copies, amounts, minutes: printMinutes }) => ({
            requestId,
            copies,
            amount: amounts.reduce((total, amount) => total + amount, 0),
            minutes: printMinutes,
          })),
        events,
        // The copies sent back still count as the run's, so the printing steps it covered stay covered.
        superseded: (run ? runItems(current.items, run.returned) : current.items).flatMap(({ requestId, copies }) =>
          supersededByPlate(printing, requestId, copies, transactionId),
        ),
      }),
      when,
      printJobId,
    )
    if (recorded) {
      const before = calibratedPrinters(calibration)
      const after = calibratedPrinters((await this.estimateBasis()).calibration)
      if (after > before) this.capture(identity?.id ?? 'server', 'estimate_calibration_applied', { printer_count: after })
    }
    return { split, recorded }
  }

  /**
   * Takes in a print Bambuddy reported: continues the print it started, finds its STL Quest printer by name, links it
   * to its plate run, and once it ends records what it measured against that run.
   */
  async receivePrint(report: PrintReport) {
    await this.printReports(() => this.takePrint(report))
  }

  private async takePrint(report: PrintReport) {
    const now = Date.now()
    const jobs = await this.repository.listPrintJobs()
    const continued = continuedPrintJob(jobs, report)
    const printer = printerNamed(await this.repository.listInventory('printers'), report.printerName)
    const ended = report.outcome !== 'printing'
    let job: PrintJob = {
      ...(continued ?? { id: crypto.randomUUID(), personal: false, receivedAt: now, ...(!ended && { startedAt: now }) }),
      ...report,
      ...((printer ?? continued?.printerId) && { printerId: printer?.id ?? continued?.printerId }),
      ...(ended && { endedAt: continued?.endedAt ?? now }),
    }
    // A repeated end event changes nothing once the print's usage is recorded.
    if (continued?.transactionId) return
    let linkedBy = continued?.plateId ? 'earlier' : 'none'
    if (!job.plateId && !job.personal) {
      const link = printJobLink(job, await this.repository.listPlates(), await this.repository.listRequests(), jobs)
      if (link && 'plateId' in link) {
        job = { ...job, plateId: link.plateId }
        linkedBy = link.by
      }
    }
    if (continued) {
      // The print's usage and personal mark are other paths' to write, so this leaves them as they now stand.
      const { id, transactionId: _recorded, filamentUsage: _spools, skips: _skips, personal: _personal, ...reported } = job
      await this.repository.updatePrintJob(id, reported)
    } else await this.repository.insertPrintJob(job)
    if (ended) await this.applyPrint(job)
    this.changed('print.received')
    this.capture('server', 'print_received', { outcome: job.outcome, linked_by: linkedBy, has_printer: Boolean(job.printerId) })
  }

  /**
   * What an ended print does to its plate run: a finished one records its measured hours and grams as the plate's
   * usage unless the plate is already recorded or shares the run with other stuff; a failed or cancelled one records
   * its hours and grams as failed usage and sends the plate's copies back to Up next.
   */
  private async applyPrint(job: PrintJob) {
    if (!job.plateId || job.transactionId || job.outcome === 'printing') return
    const plate = (await this.repository.listPlates()).find(({ id }) => id === job.plateId)
    if (!plate || !(await storedUsageTracking(this.repository))) return
    const printType = await this.platePrintType(plate).catch(() => undefined)
    if (!printType) return
    if (job.outcome === 'finished' && (plate.recording || plate.otherStuff || job.minutes === undefined)) return
    const transactionId = await this.recordPrintUsage(job, plate, printType)
    if (job.outcome !== 'finished' && plate.stage) {
      const requests = new Map((await this.repository.listRequests()).map((request) => [request.id, request]))
      const { moves } = plateMoves(plate, PLATE_RETRY_STAGE, (id) => requests.get(id)?.counts)
      const movedAt = Date.now()
      await this.repository.movePlate(
        plate.id,
        moves.map((move) => ({ ...move, filePath: requests.get(move.id)?.filePath, movedAt })),
        undefined,
        movedAt,
      )
      this.changed('plate.changed')
      this.changed('request.copiesMoved')
    }
    if (!transactionId) return
    await this.repository.updatePrintJob(job.id, { transactionId })
    await this.skipsApplied(job.id)
  }

  /**
   * Records what a print measured on its plate, as the plate's recording when it finished and as failed usage when it
   * did not. Grams go to the filaments of the spools it reported, else by its trays' materials. With
   * `replacing`, what the print recorded before, it replaces that while it is still live, and otherwise records only
   * on a plate with no recording.
   */
  private async recordPrintUsage(job: PrintJob, plate: Plate, printType: PrintType, replacing?: string) {
    const consumables = await this.consumables()
    const bySpool =
      printType === 'filament' && job.filamentUsage?.length
        ? printSpoolMaterials(job.filamentUsage, {
            ...(await this.printSpoolContext(consumables)),
            fallback: consumablesOfKind(consumables, 'filament')[0],
          })
        : undefined
    const measured = bySpool?.materials.length
      ? bySpool.materials.map((material, index) => ({ material, amount: bySpool.totals[index] }))
      : this.printMaterials(job, printType, consumables)
    const sliced = printType === 'filament' && typeof job.slicedPlate === 'object' ? job.slicedPlate : undefined
    const { input, materials } = sliced
      ? slicedPrintInput(
          sliced,
          sliced.filaments.map((filament) => this.slicedFilamentMaterial(filament, consumables, measured)),
          measured,
        )
      : {
          input: { totals: measured.map(({ amount }) => amount), otherShare: 0 } satisfies PlateTotals,
          materials: measured.map(({ material }) => material),
        }
    const minutes = job.minutes ?? sliced?.minutes ?? 0
    if (job.outcome === 'finished') {
      const run = await this.printRun(job, plate)
      const { recorded } = await this.recordPlateUsage(
        plate,
        printType,
        input,
        minutes,
        materials,
        'printer',
        undefined,
        (current) => (replacing ? current.recording?.transactionId === replacing : !current.recording),
        run,
        // Stored with the recording, before copies move, so a send that fails to move them records again in its place.
        job.id,
      )
      if (!recorded) return undefined
      this.changed('usage.recorded')
      const { transactionId } = recorded.recording!
      await this.returnSkippedCopies(job.id, plate.id, run.skipped)
      return transactionId
    }
    // Bambuddy already scales a stopped print's grams to its progress, so they are what the plate had used by then.
    const { drafts } = await this.plateRunUsage(plate, printType, input, minutes, materials, { byRecording: true })
    const failed = drafts.map((draft) => ({ ...draft, outcome: 'failed' as const }))
    if (!replacing) return (await this.appendUsage(failed)).transactionId
    const { transactionId, events } = await this.stampUsage(failed)
    // Failed usage someone already undid stays undone.
    if (!events.length || !(await this.repository.replaceUsageTransaction(replacing, events, Date.now()))) return undefined
    this.changed('usage.recorded')
    return transactionId
  }

  /**
   * Records an ended print again by what it reported since, its spools or sliced file, in place of what it recorded
   * before, and stores the new recording. A finished print that recorded nothing records only on a plate with no recording.
   */
  private async recordPrintAgain(job: PrintJob) {
    const plate = (await this.repository.listPlates()).find(({ id }) => id === job.plateId)
    const printType = plate && (await this.platePrintType(plate).catch(() => undefined))
    if (!plate || !printType || !(await storedUsageTracking(this.repository))) return false
    if (!job.transactionId && job.outcome !== 'finished') return false
    const transactionId = await this.recordPrintUsage(job, plate, printType, job.transactionId)
    if (!transactionId) return false
    await this.repository.updatePrintJob(job.id, { transactionId })
    await this.skipsApplied(job.id)
    return true
  }

  /**
   * The prints a finished print's run printed, with the copies of each skipped on the printer: none while its skips are
   * unknown, or wait for a sliced file the bridge is still to send.
   */
  private async printRun(job: PrintJob, plate: Plate): Promise<PrintRun> {
    const objects = job.skips?.objects
    if (job.outcome !== 'finished' || !objects?.length) return { items: plate.items, skipped: [] }
    // What went back is the stored print's to say, since the caller may hold it from before.
    const returned = (await this.repository.listPrintJobs()).find(({ id }) => id === job.id)?.skips?.returned
    const items = runItems(plate.items, returned)
    const fileExpected = Boolean(job.runId) && job.endedAt !== undefined && Date.now() - job.endedAt <= SLICED_FILE_WAIT_MS
    const skipped = skippedPrints(objects, job.slicedPlate, fileExpected, items, await this.repository.listRequests())
    return { items, skipped: skipped ?? [], returned }
  }

  /**
   * Sends the skipped copies of a print not sent back yet from its running plate to Up next, taking them off the plate,
   * so the plate's later moves leave them where they are.
   */
  private async returnSkippedCopies(jobId: string, plateId: string, skipped: SkippedPrint[]) {
    if (!skipped.length) return
    const stored = (await this.repository.listPrintJobs()).find(({ id }) => id === jobId)
    const plate = (await this.repository.listPlates()).find(({ id }) => id === plateId)
    if (!stored?.skips || !plate) return
    const requests = new Map((await this.repository.listRequests()).map((request) => [request.id, request]))
    const { moves, returned } = skippedCopyMoves(plate, skipped, stored.skips.returned ?? [], (id) => requests.get(id)?.counts)
    if (!moves.length) return
    const movedAt = Date.now()
    const moved = await this.repository.updatePrintSkips(
      jobId,
      stored.skips,
      { ...stored.skips, returned },
      { plateId, moves: moves.map((move) => ({ ...move, filePath: requests.get(move.id)?.filePath, movedAt })) },
    )
    if (!moved) return
    this.changed('plate.changed')
    this.changed('request.copiesMoved')
  }

  /**
   * Takes in the objects skipped on a Bambuddy print, which the bridge reads from the printer as the print ends. They
   * are stored as pending, then a finished print that recorded its plate is recorded again with them, once it can tell
   * they are its own, and they count as applied. A print not received yet is refused, so the bridge sends again later.
   */
  async receivePrintSkips(report: PrintSkipsReport) {
    await this.printReports(async () => {
      const job = (await this.repository.listPrintJobs()).find(({ runId }) => runId === report.runId)
      if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
      // Skips still pending failed partway, so a resend applies them again.
      if (sameSkippedObjects(job.skips?.objects, report.objects) && !job.skips?.pending) return
      const skips: PrintSkips = { ...job.skips, objects: report.objects, pending: true }
      if (!(await this.repository.updatePrintSkips(job.id, job.skips, skips))) throw new Response(null, { status: 503 })
      // Only a finished print's copies are told apart: a failed one already sent the whole plate back, and one that has
      // not recorded yet takes the stored skips in when it does.
      if (job.outcome === 'finished' && job.transactionId) await this.recordPrintAgain({ ...job, skips })
      if (!(await this.skipsApplied(job.id))) throw new Response(null, { status: 503 })
      this.changed('print.received')
    })
  }

  /** Marks a print's pending skips applied, once a recording of it took them in; false when they changed meanwhile. */
  private async skipsApplied(jobId: string) {
    const skips = (await this.repository.listPrintJobs()).find(({ id }) => id === jobId)?.skips
    if (!skips?.pending) return true
    const { pending: _pending, ...applied } = skips
    return await this.repository.updatePrintSkips(jobId, skips, applied)
  }

  /**
   * Takes in what a Bambuddy print used per spool, Spoolman's or its own, which the bridge sends once Bambuddy has
   * charged its spools. A print already recorded from its own end event is recorded again by spool; a plate recorded
   * from a slicer file or typed totals keeps that recording. A print not received yet is refused, so the bridge sends again later.
   */
  async receivePrintUsage(report: PrintUsageReport) {
    await this.printReports(async () => {
      const job = (await this.repository.listPrintJobs()).find(({ runId }) => runId === report.runId)
      if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
      if (sameSpoolUsage(job.filamentUsage, report.spools)) return
      // Stored once recorded, so a send that fails to record is taken in again when the bridge retries.
      const recorded = job.transactionId ? await this.recordPrintAgain({ ...job, filamentUsage: report.spools }) : false
      await this.repository.updatePrintJob(job.id, { filamentUsage: report.spools })
      this.changed('print.received')
      const context = await this.printSpoolContext(await this.consumables())
      this.capture('server', 'print_spools_received', {
        spool_count: report.spools.length,
        builtin_count: report.spools.filter((spool) => !('spoolId' in spool)).length,
        matched_count: report.spools.filter((spool) => printSpoolFilament(spool, context)).length,
        recorded,
      })
    })
  }

  /** What tells which library filament each of a print's spools counts towards. */
  private async printSpoolContext(consumables: Consumable[]): Promise<PrintSpoolContext<Consumable>> {
    return {
      spools: await this.repository.listSpoolmanSpools(),
      matches: (await this.spoolmanMatches(consumables)).matches,
      library: consumablesOfKind(consumables, 'filament'),
      presetTypes: FILAMENT_PRESET_TYPES,
    }
  }

  /**
   * The ended prints of plate runs whose sliced file the bridge should fetch from Bambuddy's archive and send. Asked on
   * every poll, so it first gives skips whose file never came their tags.
   */
  async slicedFilesWanted() {
    await this.applyOutwaitedSkips()
    const plates = await this.repository.listPlates()
    const now = Date.now()
    return (await this.repository.listPrintJobs())
      .filter((job) => wantsSlicedFile(job, plates, now))
      .slice(0, MAX_SLICED_FILES_WANTED)
      .map(({ runId, archiveId }) => ({ runId: runId!, ...(archiveId && { archiveId }) }))
  }

  /**
   * Records prints again by their skips' tags once the wait for their sliced file is over, a few each poll. One that
   * fails is tried again on the next, since its file is still missing.
   */
  private async applyOutwaitedSkips() {
    const due = (await this.repository.listPrintJobs()).filter((job) => skipsOutwaitedFile(job, Date.now()))
    for (const { id } of due.slice(0, MAX_SLICED_FILES_WANTED))
      await this.printReports(async () => {
        const job = (await this.repository.listPrintJobs()).find((candidate) => candidate.id === id)
        if (!job || !skipsOutwaitedFile(job, Date.now())) return
        await this.withoutSlicedFile(job, 'unavailable')
        this.changed('print.received')
      }).catch(() => undefined)
  }

  /**
   * Takes in a print's sliced file, which the bridge fetched from Bambuddy's archive, and records the print again from
   * it: each object's figures go to the print its name matches, scaled to what the printer measured. A print that did
   * not finish is charged what the file printed up to its progress. A file for a print STL Quest does not want one for
   * is ignored; one it cannot read is refused and not asked for again. `read` reads the file's plates, with a stopped
   * print's progress what each had printed by then.
   */
  async receivePrintSlicedFile(report: { runId: string; plate?: number }, read: (stoppedAt?: number) => Promise<SlicedPlate[]>) {
    const find = async () => {
      const job = (await this.repository.listPrintJobs()).find(({ runId }) => runId === report.runId)
      if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
      const plate = (await this.repository.listPlates()).find(({ id }) => id === job.plateId)
      return plate && wantsSlicedFile(job, [plate], Date.now()) ? { job, plate } : undefined
    }
    const wanted = await find()
    if (!wanted) return
    // Read before the print's other reports wait on it, and taken in once they are done.
    const stopped = wanted.job.outcome !== 'finished'
    const sliced = await this.slicedPlateOf(read, report.plate, stopped ? wanted.job.progress : undefined)
    await this.printReports(async () => {
      const current = await find()
      if (!current) return
      const { job, plate } = current
      if (typeof sliced === 'string') {
        await this.withoutSlicedFile(job, 'unreadable')
        throw new Response(sliced, { status: 422 })
      }
      const requests = new Map((await this.repository.listRequests()).map((request) => [request.id, request]))
      const assignments = matchSlicedObjects(
        sliced.objects,
        runItems(plate.items, job.skips?.returned).map(({ requestId }) => {
          const request = requests.get(requestId)
          return { requestId, number: request?.number, name: request?.name ?? '', fileName: request?.fileName }
        }),
      )
      const slicedPlate = printSlicedPlate(sliced, assignments, stopped)
      // Recorded before the file is stored, so a delivery that fails to record or to move a copy is asked for again.
      const recorded = await this.recordPrintAgain({ ...job, slicedPlate })
      await this.repository.updatePrintJob(job.id, { slicedPlate })
      this.changed('print.received')
      this.capture('server', 'print_sliced_file_received', {
        outcome: job.outcome,
        object_count: slicedPlate.objects.length,
        matched_count: slicedPlate.objects.filter(({ requestId }) => requestId).length,
        cut: slicedPlate.cut ?? false,
        recorded,
      })
    })
  }

  /** Takes in that the bridge cannot get a print's sliced file, so it is not asked for again. */
  async slicedFileUnavailable(runId: string) {
    await this.printReports(() => this.noSlicedFile(runId))
  }

  private async noSlicedFile(runId: string) {
    const job = (await this.repository.listPrintJobs()).find((candidate) => candidate.runId === runId)
    if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
    if (!wantsSlicedFile(job, await this.repository.listPlates(), Date.now())) return
    await this.withoutSlicedFile(job, 'unavailable')
  }

  /**
   * Gives up on a print's sliced file, so skips that waited for it count by their tags instead. Recorded before the file
   * is given up on, so a recording that fails is found again.
   */
  private async withoutSlicedFile(job: PrintJob, slicedPlate: 'unavailable' | 'unreadable') {
    // Only a print that recorded its plate takes skips in; one STL Quest chose not to record stays unrecorded.
    if (job.skips && job.outcome === 'finished' && job.transactionId) await this.recordPrintAgain({ ...job, slicedPlate })
    await this.repository.updatePrintJob(job.id, { slicedPlate })
  }

  /** The plate of a sliced file that printed, or why there is none to read. */
  private async slicedPlateOf(
    read: (stoppedAt?: number) => Promise<SlicedPlate[]>,
    index: number | undefined,
    stoppedAt: number | undefined,
  ): Promise<SlicedPlate | string> {
    let plates: SlicedPlate[]
    try {
      plates = await read(stoppedAt)
    } catch (error) {
      if (error instanceof SlicedFileError) return this.text.prints.slicedUnreadable
      throw error
    }
    const plate =
      index === undefined ? (plates.length === 1 ? plates[0] : undefined) : plates.find((candidate) => candidate.index === index)
    if (!plate) return this.text.prints.slicedPlateUnknown
    return plate.objects.length && plate.objects.length <= MAX_PLATE_OBJECTS && plate.filaments.length <= MAX_PLATE_FILAMENTS
      ? plate
      : this.text.prints.slicedUnreadable
  }

  /**
   * The library filament a sliced file's filament is: of what the print measured, the one of its colour and type, else
   * of the library, else the first measured, else the first filament, else none when the library has no filament.
   */
  private slicedFilamentMaterial(
    filament: { type?: string; color?: string },
    consumables: Consumable[],
    measured: { material: Consumable }[],
  ): Consumable | undefined {
    const of = (library: Consumable[]) => library.find(({ id }) => id === suggestedFilament(library, filament, FILAMENT_PRESET_TYPES))
    const filaments = consumablesOfKind(consumables, 'filament')
    return of(measured.map(({ material }) => material)) ?? of(filaments) ?? measured[0]?.material ?? filaments[0]
  }

  /**
   * What a reported print used of each library material: a filament print's trays by their material, a resin one's
   * grams in the first resin.
   */
  private printMaterials(job: PrintJob, printType: PrintType, consumables: Consumable[]) {
    if (printType === 'filament')
      return printFilaments(job, consumablesOfKind(consumables, 'filament'), ({ filamentPresetId }) =>
        filamentPresetId ? SPOOLMAN_CATALOGUE.presets[filamentPresetId]?.[1] : undefined,
      ).map(({ filament, grams }): { material: Consumable; amount: number } => ({ material: filament, amount: grams }))
    const resin = consumablesOfKind(consumables, 'resin')[0]
    return resin && job.grams ? [{ material: resin, amount: job.grams }] : []
  }

  /** Bambuddy's prints, newest first, each unlinked one with the request its name is tagged with, if any. */
  async printJobs(identity: Identity) {
    await this.requireUsageTracking(identity)
    const plates = await this.repository.listPlates()
    const requests = await this.repository.listRequests()
    const jobs = await this.repository.listPrintJobs()
    return jobs.map((job) => {
      const link = job.plateId || job.personal ? undefined : printJobLink(job, plates, requests, jobs)
      const suggested = link && 'requestId' in link ? requests.find(({ id }) => id === link.requestId) : undefined
      return {
        ...job,
        ...(suggested && { suggested: { requestId: suggested.id, tag: requestTag(suggested.number), name: suggested.name } }),
      }
    })
  }

  /**
   * Links a print to a plate, or to a request through a new plate of all its copies on the print's printer, and records
   * what it measured there.
   */
  async attachPrintJob(input: { jobId: string } & ({ plateId: string } | { requestId: string }), identity: Identity) {
    await this.requireUsageTracking(identity)
    await this.printReports(() => this.attachPrint(input, identity))
  }

  private async attachPrint(input: { jobId: string } & ({ plateId: string } | { requestId: string }), identity: Identity) {
    const job = (await this.repository.listPrintJobs()).find(({ id }) => id === input.jobId)
    if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
    if (job.plateId || job.transactionId) throw new Response(this.text.prints.alreadyLinked, { status: 409 })
    let plateId: string
    if ('plateId' in input) {
      if (!(await this.repository.listPlates()).some(({ id }) => id === input.plateId))
        throw new Response(this.text.plates.notFound, { status: 404 })
      plateId = input.plateId
    } else {
      const request = await this.requiredRequest(input.requestId)
      plateId = (
        await this.repository.createPlate({
          id: crypto.randomUUID(),
          ...(job.printerId && { printerId: job.printerId }),
          otherStuff: false,
          items: [{ requestId: request.id, copies: request.quantity }],
          createdAt: Date.now(),
        })
      ).id
      this.changed('plate.changed')
    }
    const linked = { ...job, plateId, personal: false }
    await this.repository.updatePrintJob(job.id, { plateId, personal: false })
    await this.applyPrint(linked)
    this.changed('print.received')
    this.capture(identity.id, 'print_attached', { target: 'plateId' in input ? 'plate' : 'request', outcome: job.outcome })
  }

  /** Marks an unlinked print as not for any request, or puts it back in the unlinked list. */
  async setPrintJobPersonal(jobId: string, personal: boolean, identity: Identity) {
    await this.requireUsageTracking(identity)
    const job = (await this.repository.listPrintJobs()).find(({ id }) => id === jobId)
    if (!job) throw new Response(this.text.prints.notFound, { status: 404 })
    if (job.plateId) throw new Response(this.text.prints.alreadyLinked, { status: 409 })
    await this.repository.updatePrintJob(job.id, { personal })
    this.changed('print.received')
    this.capture(identity.id, 'print_marked_personal', { personal })
  }

  /** Records what a print was charged in the workspace currency, or clears it. */
  async setRequestCharge(requestId: string, amount: number | null, identity: Identity) {
    this.requireAdmin(identity)
    if (amount !== null && !(Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000_000))
      throw new Response(this.text.plates.invalidCharge, { status: 400 })
    await this.requiredRequest(requestId)
    const { currency } = await this.rates()
    await this.repository.setRequestCharge(requestId, amount === null ? null : { amount, currency })
    this.changed('request.updated')
    this.capture(identity.id, 'print_charge_recorded', { has_amount: amount !== null })
  }

  private validatePlateRecord(input: PlateRecordInput, plate: Plate) {
    const onPlate = new Set(plate.items.map(({ requestId }) => requestId))
    const slots = input.materials.length
    const amount = (value: number) => Number.isFinite(value) && Math.abs(value) <= 1_000_000
    const valid =
      amount(input.minutes) &&
      input.minutes >= 0 &&
      slots >= 1 &&
      slots <= MAX_PLATE_FILAMENTS &&
      (isMeasured(input)
        ? input.objects.length <= MAX_PLATE_OBJECTS &&
          input.overhead.length === slots &&
          input.overhead.every(amount) &&
          input.objects.every(
            (object) =>
              object.amounts.length === slots &&
              object.amounts.every(amount) &&
              (object.seconds === undefined || (Number.isFinite(object.seconds) && object.seconds >= 0)),
          )
        : input.totals.length === slots && input.totals.every(amount) && input.otherShare >= 0 && input.otherShare < 1)
    if (!valid) throw new Response(this.text.plates.invalid, { status: 400 })
    if (isMeasured(input) && input.objects.some(({ requestId }) => requestId !== undefined && !onPlate.has(requestId)))
      throw new Response(this.text.plates.notOnPlate, { status: 400 })
  }

  /** The library material of each slot; one named on the spot joins the library, unpriced unless a price was given. */
  private async plateMaterials(choices: PlateMaterialChoice[], printType: PrintType, identity: Identity) {
    let library = await this.consumables()
    const materials: Consumable[] = []
    for (const choice of choices) {
      if ('consumableId' in choice) {
        const material = library.find(({ id }) => id === choice.consumableId)
        if (!material) throw new Response(this.text.usage.unknownConsumable, { status: 400 })
        if (material.kind !== printType) throw new Response(this.text.usage.materialMismatch, { status: 400 })
        materials.push(material)
        continue
      }
      const name = choice.name.trim()
      // No price is stored as zero, which records usage unpriced and leaves the library asking for one.
      const price = choice.price ?? 0
      const created: Consumable =
        printType === 'resin'
          ? { id: crypto.randomUUID(), kind: 'resin', name, pricePerLitre: price, densityGramsPerMl: TYPICAL_RESIN_DENSITY_GRAMS_PER_ML }
          : { id: crypto.randomUUID(), kind: 'filament', name, pricePerKg: price }
      library = await this.changeInventory('consumables', identity, (items) => [...items, created])
      materials.push(created)
    }
    return materials
  }

  /** A print's material estimate per copy in the plate's print type, which a typed plate total is split by. */
  private platePrintEstimate(
    request: PrintRequest,
    printType: PrintType | undefined,
    printers: PrinterProfile[],
    estimates: EstimateBasis,
  ) {
    const type = printType ?? printers.find(({ id }) => id === request.printerId)?.printType ?? request.requestedPrintType
    return type
      ? requestPrintEstimate({ ...request, printType: type, ...this.estimateFields(estimates, request, type) })?.material
      : undefined
  }

  async createInventoryItem<Kind extends InventoryKind>(kind: Kind, item: InventoryItems[Kind], identity: Identity) {
    const created = await this.withServerFields(kind, item)
    return await this.changeInventory(kind, identity, (items) => {
      if (items.some(({ id }) => id === item.id)) throw new Response(this.text.inventory.exists, { status: 409 })
      return [...items, { ...created, archived: undefined }]
    })
  }

  /** An item with what only the server sets: a quoting preset's digest of its engine and profiles, never the caller's. */
  private async withServerFields<Kind extends InventoryKind>(kind: Kind, item: InventoryItems[Kind]): Promise<InventoryItems[Kind]> {
    if (kind !== 'quotingPresets') return item
    const preset = item as QuotingPreset
    return { ...preset, digest: await quotingPresetDigest(preset) } as InventoryItems[Kind]
  }

  /**
   * Adds several consumables under one lock, such as the colours of one filament, so they land together or not at all.
   * While stock is tracked, each is counted at `onHand`, in its own unit, as one undoable step. A retry of the same add
   * is safe: items already stored under the same IDs are kept as they are, and each count records only the difference.
   */
  async createConsumables(items: Consumable[], onHand: number | undefined, identity: Identity) {
    if (onHand !== undefined) await this.requireUsageTracking(identity)
    const library = await this.changeInventory('consumables', identity, (current) => [
      ...current,
      ...items.filter((item) => !current.some(({ id }) => id === item.id)).map((item) => ({ ...item, archived: undefined })),
    ])
    if (onHand !== undefined) {
      const stored = await this.landed(items.map((item) => library.find(({ id }) => id === item.id) ?? item))
      const levels = stockLevels(stored, await this.repository.stockTotals())
      const corrections = stored.flatMap((item, index) => {
        const amount = onHand - levels[index].onHand
        return amount ? [{ stage: 'stock' as const, kind: 'correction' as const, ...consumed(item), amount }] : []
      })
      if (corrections.length) await this.appendUsage(corrections, identity)
    }
    this.capture(identity.id, 'consumables_added', {
      item_count: items.length,
      consumable_kind: items[0].kind,
      has_stock: onHand !== undefined,
    })
    return library
  }

  /** Gives a catalogued filament's price to the other active colours of its product. */
  async shareFilamentPrice(consumableId: string, identity: Identity) {
    let colours = 0
    const stores = await this.repository.listInventory('stores')
    const { currency } = await this.rates()
    const library = await this.changeInventory('consumables', identity, (current) => {
      const source = current.find(({ id }) => id === consumableId)
      if (source?.kind !== 'filament') throw new Response(this.text.inventory.notFound, { status: 404 })
      colours = samePricedColours(current, source, stores, currency).length
      return withSharedFilamentPrice(current, consumableId, stores, currency)
    })
    this.capture(identity.id, 'filament_price_shared', { colour_count: colours })
    return library
  }

  /**
   * Stores an edit to one item; archiving has its own action, so the item stays archived or active as it is. A store's
   * edit reprices what it sells with it: its prices keep their value in its new currency, and `shippingTakenOut` moves
   * the shipping share in them.
   */
  async updateInventoryItem<Kind extends InventoryKind>(
    kind: Kind,
    item: InventoryItems[Kind],
    identity: Identity,
    shippingTakenOut?: ShippingTakenOut,
  ) {
    if (kind === 'stores') return (await this.updateStore(item, identity, shippingTakenOut)) as InventoryItems[Kind][]
    const updated = await this.withServerFields(kind, item)
    return await this.changeInventory(kind, identity, (items) =>
      this.replacingItem(items, item.id, (stored) => ({ ...updated, archived: stored.archived })),
    )
  }

  private async updateStore(store: Store, identity: Identity, shippingTakenOut: ShippingTakenOut | undefined) {
    this.requireAdmin(identity)
    const { currency } = await this.rates()
    const { previous, items } = await this.repository.changeStores((stores, consumables) => {
      const next = this.replacingItem(stores, store.id, (stored) => ({ ...store, archived: stored.archived }))
      this.validateInventory('stores', stores, next, undefined)
      const index = stores.findIndex(({ id }) => id === store.id)
      return { stores: next, consumables: pricedStoreItems(consumables, stores[index], next[index], currency, shippingTakenOut) }
    })
    this.changed('inventory.changed')
    this.captureInventory('stores', identity.id, previous, items)
    return items
  }

  async setInventoryItemArchived(kind: InventoryKind, id: string, archived: boolean, identity: Identity) {
    const items = await this.changeInventory(kind, identity, (current) =>
      this.replacingItem(current, id, (stored) => ({ ...stored, archived: archived || undefined })),
    )
    this.capture(identity.id, 'inventory_item_archived', { inventory_kind: kind, archived })
    return items
  }

  /** What names an item, so the confirmation before deleting it can say what loses the link. */
  async inventoryReferences(kind: InventoryKind, id: string, identity: Identity) {
    this.requireAdmin(identity)
    return await this.repository.inventoryReferences(kind, id)
  }

  /** Deletes an archived item for good; usage keeps its name and cost, and the rest that named it loses the link. */
  async deleteInventoryItem(kind: InventoryKind, id: string, identity: Identity) {
    this.requireAdmin(identity)
    const { currency } = await this.rates()
    const { item, references, items } = await this.repository.deleteInventoryItem(
      kind,
      id,
      (stored) => {
        if (!stored) throw new Response(this.text.inventory.notFound, { status: 404 })
        if (!canDeleteInventoryItem(stored)) throw new Response(this.text.inventory.notArchived, { status: 409 })
      },
      (consumable, store) => movedToStore(consumable, undefined, [store], currency),
    )
    this.changed('inventory.deleted')
    this.capture(identity.id, 'inventory_item_deleted', {
      inventory_kind: kind,
      item_kind: kind === 'stores' ? 'store' : kind === 'quotingPresets' ? 'quoting_preset' : deletedItemKind(kind, item),
      request_count: references.requests,
      plate_count: references.plates,
      usage_count: references.usage,
      stock_count: references.stock,
      equipment_count: references.supplies,
      part_count: references.parts,
      consumable_count: references.bought,
      material_count: references.materials,
      preset_count: references.quotingPresets,
      estimate_count: references.estimates,
    })
    return items
  }

  async skipPrinterSetup(identity: Identity) {
    this.requireAdmin(identity)
    await this.repository.setSetting(PRINTERS_SKIPPED_SETTING, true)
    this.changed('settings.changed')
  }

  private replacingItem<Item extends { id: string; archived?: boolean }>(items: Item[], id: string, replace: (stored: Item) => Item) {
    if (!items.some((item) => item.id === id)) throw new Response(this.text.inventory.notFound, { status: 404 })
    return items.map((item) => (item.id === id ? replace(item) : item))
  }

  private async changeInventory<Kind extends InventoryKind>(
    kind: Kind,
    identity: Identity,
    change: (items: InventoryItems[Kind][]) => InventoryItems[Kind][],
  ) {
    this.requireAdmin(identity)
    // Read outside the lock, so a store or printer deleted in that moment is still refused, by the foreign key instead.
    const stores = await this.inventoryStores(kind)
    const printers = await this.inventoryPrinters(kind)
    const { previous, items } = await this.repository.changeInventory(kind, (current) => {
      const next = change(current)
      this.validateInventory(kind, current, next, stores, printers)
      return next
    })
    this.changed('inventory.changed')
    this.captureInventory(kind, identity.id, previous, items)
    return items
  }

  /** The printers a quoting preset may bind to, read outside the lock as the stores a consumable names are. */
  private async inventoryPrinters(kind: InventoryKind) {
    return kind === 'quotingPresets' ? await this.repository.listInventory('printers') : undefined
  }

  private async inventoryStores(kind: InventoryKind) {
    return kind === 'consumables' ? new Set((await this.repository.listInventory('stores')).map(({ id }) => id)) : undefined
  }

  /** Checks only what the change touched, so an item stored before a rule existed never blocks editing another. */
  private validateInventory<Kind extends InventoryKind>(
    kind: Kind,
    previous: InventoryItems[Kind][],
    next: InventoryItems[Kind][],
    stores: Set<string> | undefined,
    printers?: PrinterProfile[],
  ) {
    const active = activeItems(next).length
    if (active > INVENTORY_LIMITS[kind] && active > activeItems(previous).length)
      throw new Response(this.text.inventory.full(INVENTORY_LIMITS[kind]), { status: 409 })
    const stored = new Map(previous.map((item) => [item.id, JSON.stringify(item)]))
    const changed = next.filter((item) => stored.get(item.id) !== JSON.stringify(item))
    if (kind === 'printers') {
      for (const printer of changed as PrinterProfile[]) {
        const error = printerValidationError(printer, next as PrinterProfile[], this.messages())
        if (error) throw new Response(error, { status: 400 })
      }
    }
    if (stores && (changed as Consumable[]).some(({ storeId }) => storeId !== undefined && !stores.has(storeId)))
      throw new Response(this.text.inventory.storeMissing, { status: 409 })
    // An active preset slices for a filament printer; binding one to a resin printer, or to one that is gone, is
    // refused. An archived one slices nothing, so a printer that became a resin printer never keeps it from archiving.
    if (printers) {
      const filament = new Set(printers.filter((printer) => printer.printType === 'filament').map(({ id }) => id))
      const slicing = (changed as QuotingPreset[]).filter((preset) => !preset.archived)
      if (slicing.some(({ printerId }) => printerId !== undefined && !filament.has(printerId)))
        throw new Response(this.text.inventory.presetPrinter, { status: 409 })
    }
  }

  private captureInventory<Kind extends InventoryKind>(
    kind: Kind,
    identity: string,
    previous: InventoryItems[Kind][],
    items: InventoryItems[Kind][],
  ) {
    if (kind === 'printers') {
      this.capture(identity, 'printer_saved', {
        printer_count: activeItems(items).length,
        ...printerProfileChanges(previous as PrinterProfile[], items as PrinterProfile[]),
      })
    } else if (kind === 'equipment') {
      const active = activeItems(items as EquipmentItem[])
      this.capture(identity, 'equipment_saved', {
        equipment_count: active.length,
        catalogue_count: active.filter((item) => item.presetId).length,
        with_supplies_count: active.filter((item) => item.supplies.length).length,
      })
    } else if (kind === 'stores') {
      const active = activeItems(items as Store[])
      this.capture(identity, 'stores_saved', {
        store_count: active.length,
        with_shipping_count: active.filter((store) => store.shippingCost !== undefined).length,
        with_free_shipping_count: active.filter((store) => store.freeShippingOver !== undefined).length,
        with_currency_count: active.filter((store) => store.currency !== undefined).length,
        with_usual_order_count: active.filter((store) => store.usualOrder !== undefined).length,
        with_url_count: active.filter((store) => store.url !== undefined).length,
      })
    } else if (kind === 'quotingPresets') {
      const active = activeItems(items as QuotingPreset[])
      this.capture(identity, 'quoting_presets_saved', {
        preset_count: active.length,
        with_printer_count: active.filter((preset) => preset.printerId !== undefined).length,
      })
    } else {
      const library = items as Consumable[]
      this.capture(identity, 'consumables_saved', {
        resin_count: consumablesOfKind(library, 'resin').length,
        filament_count: consumablesOfKind(library, 'filament').length,
        part_count: consumablesOfKind(library, 'part').length,
        supply_count: consumablesOfKind(library, 'supply').length,
        catalogue_supply_count: consumablesOfKind(library, 'supply').filter((supply) => supply.supplyPresetId).length,
        with_store_count: activeItems(library).filter((consumable) => consumable.storeId).length,
      })
    }
  }

  /** Only admins record, read, or undo usage, and only while the workspace tracks it; turning tracking off keeps the log. */
  private async requireUsageTracking(identity: Pick<Identity, 'role'>) {
    this.requireAdmin(identity)
    if (!(await storedUsageTracking(this.repository))) throw new Response(this.text.usage.trackingOff, { status: 409 })
  }

  private async consumables() {
    return await this.repository.listInventory('consumables')
  }

  /** The library as usage prices it: in the workspace currency, with each store's shipping spread over its prices. */
  private async pricedConsumables() {
    return await this.landed(await this.consumables())
  }

  private async landed(consumables: Consumable[]) {
    return landedConsumables(consumables, await this.repository.listInventory('stores'), (await this.rates()).currency)
  }

  private async spoolmanMatches(
    consumables: Consumable[],
  ): Promise<{ filaments: ReturnType<typeof spoolmanFilaments>; matches: Map<number, SpoolmanMatch> }> {
    const filaments = spoolmanFilaments(await this.repository.listSpoolmanSpools())
    if (!filaments.length) return { filaments, matches: new Map() }
    return {
      filaments,
      matches: matchSpoolmanFilaments(filaments, consumables, await this.repository.listSpoolmanLinks(), SPOOLMAN_CATALOGUE),
    }
  }

  /** Stock of the library filaments Spoolman manages. */
  private async spoolmanStock(consumables: Consumable[]) {
    const { filaments, matches } = await this.spoolmanMatches(consumables)
    return spoolmanStock(filaments, matches)
  }

  private async appendUsage(drafts: UsageDraft[], identity?: Identity) {
    const { transactionId, events } = await this.stampUsage(drafts, identity)
    await this.repository.appendUsageEvents(events)
    if (events.length) this.changed('usage.recorded')
    return { transactionId: events.length ? transactionId : undefined, events }
  }

  /** A printing step for copies a recorded plate already measured: kept in the log, but replaced by the plate from the start. */
  private async appendCoveredUsage(drafts: UsageDraft[], supersededBy: string, identity: Identity) {
    const { events } = await this.stampUsage(drafts, identity)
    await this.repository.appendUsageEvents(events.map((event) => ({ ...event, undoneAt: event.createdAt, supersededBy })))
    return { transactionId: undefined, events: [], coveredByPlate: true }
  }

  /** One action's events under one transaction, priced in today's currency and dated now unless a draft says when. */
  private async stampUsage(drafts: (UsageDraft & { createdAt?: number })[], identity?: Identity) {
    const transactionId = crypto.randomUUID()
    const now = Date.now()
    const { currency } = await this.rates()
    const events: UsageEvent[] = drafts.map((draft) => ({
      createdAt: now,
      ...draft,
      id: crypto.randomUUID(),
      transactionId,
      ...(identity && { userId: identity.id }),
      ...(draft.unitPrice !== undefined && { currency }),
    }))
    return { transactionId, events }
  }

  /** The public request form's settings, with whether the workspace has priced its work so the form can show prices. */
  async requestFormSettings(identity: Identity) {
    this.requireAdmin(identity)
    return { settings: await this.storedRequestForm(), pricingSaved: await this.pricingSaved() }
  }

  /** Stores the form's settings; an accent or site list left out keeps the stored one, as a tab opened before they existed sends. */
  async saveRequestFormSettings(
    identity: Identity,
    changes: Omit<RequestFormSettings, LaterRequestFormSetting> & Partial<Pick<RequestFormSettings, LaterRequestFormSetting>>,
  ) {
    this.requireAdmin(identity)
    const stored = await this.storedRequestForm()
    const settings: RequestFormSettings = {
      ...changes,
      accentColor: changes.accentColor ?? stored.accentColor,
      embedOrigins: changes.embedOrigins ?? stored.embedOrigins,
      dailySubmissionLimit: changes.dailySubmissionLimit ?? stored.dailySubmissionLimit,
    }
    if (!validRequestFormSettings(settings)) throw new Response(this.text.requestForm.invalidSettings, { status: 400 })
    await this.repository.setSetting(REQUEST_FORM_SETTING, settings)
    this.changed('settings.changed')
    this.capture(identity.id, 'request_form_settings_saved', {
      enabled: settings.enabled,
      was_enabled: stored.enabled,
      show_prices: settings.showPrices,
      has_minimum_order: settings.minimumOrderPrice > 0,
      has_price_note: Boolean(settings.priceNote),
      has_accent: Boolean(settings.accentColor),
      embed_site_count: settings.embedOrigins.length,
    })
    return settings
  }

  /**
   * What the public request form shows a signed-out visitor: what the workspace prints, in which materials, whether it
   * quotes, and how its estimate reads. A closed form answers as a workspace that does not exist, and reveals nothing.
   */
  async publicRequestForm() {
    const form = await this.openRequestForm()
    const printTypes = await storedWorkspacePrintTypes(this.repository)
    const logo = await this.repository.getSetting<EmailLogo>(EMAIL_LOGO_SETTING)
    return {
      printTypes,
      materials: requestFormMaterials(await this.consumables(), printTypes),
      showPrices: form.quotes,
      priceNote: form.quotes ? form.priceNote : '',
      accentColor: form.accentColor,
      ...(logo && { logo: emailLogoDataUrl(logo) }),
    }
  }

  /**
   * Starts a visitor's model upload to the public form, before any request exists: the form must be open, the model must be
   * a format and size the form takes, and the workspace and the visitor (`client`, an opaque key for their address) must
   * hold fewer guest uploads than their caps. The upload expires once it stops arriving, and a few hours after it is
   * measured whether or not a request takes it.
   */
  async startGuestUpload(upload: { id: string; fileName: string; bytes: number; client: string }, now = Date.now()) {
    await this.openRequestForm()
    if (!modelFormat(upload.fileName)) throw new Response(this.text.publicUpload.unsupported, { status: 415 })
    if (!(upload.bytes > 0) || upload.bytes > PUBLIC_UPLOAD_LIMITS.maxBytes)
      throw new Response(this.text.publicUpload.tooLarge(PUBLIC_UPLOAD_LIMITS.maxBytes / 1024 / 1024), { status: 413 })
    const reservation = await this.repository.reserveGuestUpload(
      { ...upload, createdAt: now, expiresAt: now + PUBLIC_UPLOAD_LIMITS.idleMs },
      { ...PUBLIC_UPLOAD_LIMITS.perWorkspace, perClient: PUBLIC_UPLOAD_LIMITS.perClient.held },
    )
    if (reservation === 'workspaceFull') throw new Response(this.text.publicUpload.workspaceBusy, { status: 429 })
    if (reservation === 'clientFull') throw new Response(this.text.publicUpload.tooMany, { status: 429 })
  }

  /** Gives a guest upload still arriving another idle period as its next chunk starts; false once it expired or is gone. */
  async keepGuestUploadAlive(id: string, now = Date.now()) {
    return await this.repository.keepGuestUploadAlive(id, now, now + PUBLIC_UPLOAD_LIMITS.idleMs)
  }

  /**
   * Holds a guest upload whose last byte arrived as long as a measured one, so a busy asset queue cannot expire it while it
   * waits to be measured; false when it expired before it finished.
   */
  async receivedGuestUpload(id: string, now = Date.now()) {
    return await this.repository.keepGuestUploadAlive(id, now, now + PUBLIC_UPLOAD_LIMITS.ttlMs)
  }

  /** Records what the asset worker measured of a finished guest upload; false when it expired meanwhile. */
  async measureGuestUpload(id: string, measurement: GuestUploadMeasurement, now = Date.now()) {
    return await this.repository.measureGuestUpload(id, measurement, now, now + PUBLIC_UPLOAD_LIMITS.ttlMs)
  }

  async removeGuestUpload(id: string) {
    await this.repository.removeGuestUpload(id)
  }

  /** A visitor's measured model, as the public form shows it back; null once it expired or before it is measured. */
  async publicModel(uploadId: string, now = Date.now()): Promise<PublicModel | null> {
    await this.openRequestForm()
    const upload = await this.measuredGuestUpload(uploadId, now)
    return upload ? { fileName: upload.fileName, dimensions: upload.measurement.dimensions } : null
  }

  /**
   * The estimate the public form shows for a visitor's measured upload and their choices: `expired` once the upload is
   * gone, and a null quote for a model with no closed volume to price.
   */
  async quotePublicRequest(input: PublicQuoteRequest, now = Date.now()) {
    const form = await this.openRequestForm()
    // With prices off the form quotes nothing, and says so the way it says a workspace does not exist.
    if (!form.quotes) throw new Response(this.text.workspace.notFound, { status: 404 })
    if (!(await storedWorkspacePrintTypes(this.repository)).includes(input.printType))
      throw new Response(this.text.request.printTypeNotOffered, { status: 400 })
    const upload = await this.measuredGuestUpload(input.uploadId, now)
    if (!upload) return { status: 'expired' as const }
    const estimate = await this.publicQuoteSource(input.uploadId, input.printType, now, { wait: true })
    if (estimate.source === 'pending') return { status: 'estimating' as const }
    const quote = await this.quoteGuestUpload(form, upload.measurement, input, estimate)
    if (quote)
      this.capture('server', 'public_quote_shown', {
        print_type: input.printType,
        quantity: input.quantity,
        minimum_applied: quote.minimumApplied,
        estimate_source: quote.source,
      })
    return { status: 'quoted' as const, quote: quote ?? null }
  }

  /**
   * Takes a visitor's request through the public form, with their measured upload or a link for its model. The form must
   * be open and offer the print type and material; the request stores the estimate the form showed, if any, and a contact
   * requester. `stageGuestUpload` puts the upload's file where staging finishes uploads from, once everything else checks
   * out. Refused, without storing anything, once the workspace took its day's requests or while the contact's address has
   * an open request waiting on its confirmation link.
   */
  async submitPublicRequest(
    submission: PublicSubmission,
    confirmationTokenHash: string,
    stageGuestUpload: (uploadId: string) => Promise<StagedGuestUpload | undefined>,
    now = Date.now(),
  ) {
    const form = await this.openRequestForm()
    const fields = await this.publicRequestFields(submission)
    const publicIntake = (quote: StoredQuote | undefined) => ({ ...(quote && { quote }), confirmationTokenHash })
    if ('sourceUrl' in submission.model) {
      const created = await this.repository.createPublicRequest(
        {
          ...fields,
          name: publicRequestName(submission.model),
          sourceUrl: submission.model.sourceUrl,
          publicIntake: publicIntake(undefined),
        },
        now,
        form.dailySubmissionLimit,
      )
      if (created.status !== 'created') return created
      return this.submittedPublicRequest(created.id, submission, false)
    }
    const { uploadId } = submission.model
    const upload = await this.measuredGuestUpload(uploadId, now)
    if (!upload) return { status: 'expired' as const }
    // A cheap look first, so a refused submission copies no model; the lock in the repository decides.
    const admission = await this.repository.publicAdmission(fields.contact.email, now, form.dailySubmissionLimit)
    if (admission.status !== 'admitted') return admission
    // The request stores the quote the form showed: a slicer estimate only once it landed, as the form then showed it.
    const priced = form.quotes
      ? await this.quoteGuestUpload(
          form,
          upload.measurement,
          submission,
          await this.publicQuoteSource(uploadId, submission.printType, now, { wait: false }),
        )
      : undefined
    const staged = await stageGuestUpload(uploadId)
    if (!staged) return { status: 'expired' as const }
    const requestId = crypto.randomUUID()
    const operation: GuestUploadOperation = {
      kind: 'guestUpload',
      uploadId,
      requestId,
      partPath: staged.partPath,
      destinationPath: this.assets.createPath(requestId, upload.fileName),
      request: {
        ...fields,
        name: publicRequestName({ fileName: upload.fileName }),
        fileName: upload.fileName,
        publicIntake: publicIntake(priced && { ...priced, quantity: submission.quantity }),
      },
    }
    const operationId = crypto.randomUUID()
    const begun = await this.repository.beginGuestUploadOperation(operationId, operation, now, form.dailySubmissionLimit)
    if (begun.status !== 'begun') {
      if (staged.copy) await this.staging.remove(staged.partPath).catch(() => undefined)
      return begun
    }
    const pending = (await this.repository.listOperations()).find(({ id }) => id === operationId)
    if (!pending) throw new Error('guest upload operation was not created')
    const id = await this.resumeOperation(pending, { live: true })
    if (!id) throw new Response(this.text.publicUpload.expired, { status: 410 })
    return this.submittedPublicRequest(id, submission, Boolean(priced))
  }

  /** Marks the public request a confirmation link's token hash names confirmed; false once it is confirmed or gone. */
  async confirmPublicRequest(tokenHash: string, now = Date.now()) {
    const requestId = await this.repository.confirmPublicRequest(tokenHash, now)
    if (!requestId) return false
    this.changed('request.updated')
    this.capture('server', 'public_request_confirmed', {})
    // Its stage emails wait for this confirmation (see `stageEmailRecipient`), so a visitor can make the workspace mail
    // only an address its owner opened a link at. The received email goes now, with its tracking link; a stage the
    // request reached before the confirmation sends nothing, and the stages it reaches from here on email as usual.
    await this.notifyStages({ stage: 'received', requestIds: [requestId] }, undefined)
    return true
  }

  /** Lets a public request's address send another once its confirmation email could not go out. */
  async forgetPublicConfirmation(requestId: string) {
    await this.repository.forgetPublicConfirmation(requestId)
  }

  private async submittedPublicRequest(requestId: string, submission: PublicSubmission, quoteShown: boolean) {
    this.changed('request.created')
    this.capture('server', 'public_request_submitted', {
      has_upload: 'uploadId' in submission.model,
      print_type: submission.printType,
      quote_shown: quoteShown,
    })
    return { status: 'submitted' as const, requestId }
  }

  /**
   * The fields every public request shares, checked as the form offers them: an offered print type, one of the form's
   * materials for it, a quantity and notes within bounds, a contact, and a web link when the model is one.
   */
  private async publicRequestFields(submission: PublicSubmission) {
    const printTypes = await storedWorkspacePrintTypes(this.repository)
    if (!printTypes.includes(submission.printType)) throw new Response(this.text.request.printTypeNotOffered, { status: 400 })
    // The form offers fewer materials than any request may name, so a material is checked against the form's own list.
    const offered = requestFormMaterials(await this.consumables(), [submission.printType])
    if (submission.materialId !== undefined && !offered.some(({ id }) => id === submission.materialId))
      throw new Response(this.text.requestForm.materialNotOffered, { status: 400 })
    const contact = requestContact(submission.contact.name, submission.contact.email)
    const notes = submission.notes?.trim()
    if (
      !contact ||
      !validRequestQuantity(submission.quantity) ||
      (notes?.length ?? 0) > MAX_REQUEST_NOTES_LENGTH ||
      ('sourceUrl' in submission.model && !validSourceUrl(submission.model.sourceUrl))
    )
      throw new Response(this.text.requestForm.invalidSubmission, { status: 400 })
    return {
      quantity: submission.quantity,
      ownerUserId: null,
      contact,
      notes: notes || undefined,
      requestedPrintType: submission.printType,
      automaticPrinterAssignment: false,
      materialId: submission.materialId,
    }
  }

  /**
   * What prices a guest upload's public quote (see `publicQuoteEstimate`): the slicer worker's estimate of it only for a
   * filament print while slicer quotes are on, and geometry otherwise.
   */
  private async publicQuoteSource(uploadId: string, printType: PrintType, now: number, options: { wait: boolean }) {
    if (printType !== 'filament' || !(await this.slicerQuoteSettingsStored()).enabled) return { source: 'geometry' as const }
    return publicQuoteEstimate(
      await this.repository.guestEstimate(uploadId),
      await this.repository.listInventory('quotingPresets'),
      now,
      options,
    )
  }

  /**
   * The estimate for a measured guest upload with a visitor's choices, priced from the slicer's figures when `estimate`
   * carries them; undefined when its model has no closed volume.
   */
  private async quoteGuestUpload(
    form: RequestFormSettings,
    measurement: GuestUploadMeasurement,
    input: Pick<PublicQuoteRequest, 'printType' | 'materialId' | 'quantity'>,
    estimate: PublicQuoteEstimate,
  ) {
    if (measurement.volumeMm3 === undefined) return undefined
    return quotePublicRequest(
      {
        rates: await this.rates(),
        consumables: await this.pricedConsumables(),
        equipment: await this.repository.listInventory('equipment'),
        form,
      },
      {
        printType: input.printType,
        materialId: input.materialId,
        quantity: input.quantity,
        geometry: {
          volumeMm3: measurement.volumeMm3,
          surfaceAreaMm2: measurement.surfaceAreaMm2,
          heightMm: measurement.dimensions.heightMm,
        },
        ...((estimate.source === 'slicer' || estimate.source === 'unavailable') && { slicer: estimate }),
      },
    )
  }

  private async measuredGuestUpload(uploadId: string, now: number) {
    const upload = await this.repository.guestUpload(uploadId, now)
    return upload?.measurement ? { ...upload, measurement: upload.measurement } : undefined
  }

  private async storedRequestForm() {
    return storedRequestFormSettings(await this.repository.getSetting<Partial<RequestFormSettings>>(REQUEST_FORM_SETTING))
  }

  private async openRequestForm() {
    const form = await openRequestForm(this.repository)
    if (!form) throw new Response(this.text.workspace.notFound, { status: 404 })
    return form
  }

  private async pricingSaved() {
    return (await this.repository.getSetting(PRICE_CALCULATOR_SETTING)) !== undefined
  }

  private async pastPrintUsage() {
    const { settings, calibration } = await this.estimateBasis()
    return usageBackfill(await this.repository.listRequests(), {
      rates: settings,
      calibration,
      printers: await this.repository.listInventory('printers'),
      consumables: await this.pricedConsumables(),
      recorded: new Set(await this.repository.usageRequestIds()),
    })
  }

  /** What every estimate reads now: the workspace's estimate settings, its library, and its calibration. */
  private async estimateBasis(): Promise<EstimateBasis> {
    const settings = await this.rates()
    const consumables = await this.consumables()
    return { settings, consumables, calibration: await this.calibration(settings, consumables) }
  }

  /** A print's automatic estimate on its printer and in the density of the material it is made in. */
  private estimateFields(
    { settings, consumables, calibration }: EstimateBasis,
    request: Pick<PrintRequest, 'modelDimensions' | 'modelVolumeMm3' | 'modelSurfaceAreaMm2' | 'printerId' | 'materialId'>,
    printType: PrintType | undefined,
  ) {
    const material = printType && requestMaterial(consumables, printType, request.materialId)
    return automaticEstimateFields({ ...request, densityGramsPerCm3: filamentDensity(material) }, printType, settings, calibration)
  }

  /** Fits the estimate to what the workspace's recorded plates measured (see core/estimateCalibration). */
  private async calibration(settings: MaterialEstimateSettings, consumables: Consumable[]): Promise<EstimateCalibration> {
    return calibrateEstimates(await this.recordedPrints(consumables), await this.repository.listInventory('printers'), settings)
  }

  /** Each filament printer's rate and where it came from, the fitted allowances, and how close estimates land. */
  async calibrationReport() {
    const settings = await this.rates()
    const consumables = await this.consumables()
    return calibrationReport(await this.recordedPrints(consumables), await this.repository.listInventory('printers'), settings)
  }

  /**
   * Each quoting preset's estimates for its current profiles, and how far they land from the recorded plates of the same
   * prints beside the geometry estimate on those prints (see `presetEstimateReports`). Admin-only, as presets are.
   */
  async slicerEstimateReport(identity: Identity) {
    this.requireAdmin(identity)
    const presets = await this.presetEstimateReports()
    return {
      presets,
      quotes: {
        ...(await this.slicerQuoteSettingsStored()),
        gate: publicQuoteGate(await this.repository.listInventory('quotingPresets'), presets),
      },
    }
  }

  /** Whether public quotes may be priced from the slicer worker's estimates of visitors' uploads; admin-only. */
  async saveSlicerQuoteSettings(settings: SlicerQuoteSettings, identity: Identity) {
    this.requireAdmin(identity)
    const stored = storedSlicerQuoteSettings(settings)
    await this.repository.setSetting(SLICER_QUOTES_SETTING, stored)
    this.changed('settings.changed')
    this.capture(identity.id, 'slicer_quotes_changed', { enabled: stored.enabled })
    return stored
  }

  private async presetEstimateReports() {
    const settings = await this.rates()
    const consumables = await this.consumables()
    const printers = await this.repository.listInventory('printers')
    const prints = await this.recordedPrints(consumables)
    const filament = prints.filter(({ printType }) => printType === 'filament')
    const jobs = await this.repository.estimateJobsFor(filament.map(({ requestId }) => requestId))
    return presetEstimateReports(
      await this.repository.listInventory('quotingPresets'),
      await this.repository.estimateJobCounts(),
      jobs,
      filament,
      (compared) => heldOutPrintErrors(prints, compared, printers, settings),
    )
  }

  private async slicerQuoteSettingsStored() {
    return storedSlicerQuoteSettings(await this.repository.getSetting<Partial<SlicerQuoteSettings>>(SLICER_QUOTES_SETTING))
  }

  /**
   * Asks the slicer worker to estimate a measured guest upload for its public quote, when that quote may come from one:
   * slicer quotes are on, the form quotes filament prints, the model is a format the worker slices as uploaded, and the
   * public quote preset passed its gate (see `publicQuoteGate`). The gate is read here, once per upload, so a quote the
   * form asks for again and again never weighs every recorded print. False when nothing was asked for.
   */
  async requestGuestEstimate(uploadId: string, now = Date.now()) {
    if (!(await this.guestEstimatesOpen()) || !(await storedWorkspacePrintTypes(this.repository)).includes('filament')) return false
    const upload = await this.measuredGuestUpload(uploadId, now)
    if (!upload || upload.measurement.volumeMm3 === undefined || !guestEstimateFormat(upload.fileName)) return false
    const presets = await this.repository.listInventory('quotingPresets')
    const preset = publicQuotePreset(presets)
    if (!preset || publicQuoteGate(presets, await this.presetEstimateReports()).status !== 'ready') return false
    return await this.repository.requestGuestEstimate({ uploadId, presetId: preset.id, presetDigest: preset.digest, requestedAt: now })
  }

  /** Where one request's slicer estimate stands (see `requestSlicerEstimate`), or null when nothing estimates it. */
  async requestSlicerEstimate(id: string, identity: Identity) {
    this.requireAdmin(identity)
    const read = await this.repository.requestEstimate(id)
    if (!read) throw new Response(this.text.access.notFound, { status: 404 })
    const printers = await this.repository.listInventory('printers')
    const estimate = requestSlicerEstimate(
      read.request,
      read.job,
      await this.repository.listInventory('quotingPresets'),
      new Map(printers.map((printer) => [printer.id, printer.printType])),
      Date.now(),
    )
    return estimate ?? null
  }

  /** The prints recorded plates measured for themselves, each in the density of the filament it names. */
  private async recordedPrints(consumables: Consumable[]) {
    const items = (await this.repository.recordedPlateItems(CALIBRATION_HISTORY_LIMIT)).map((item) => ({
      ...item,
      densityGramsPerCm3: filamentDensity(requestMaterial(consumables, 'filament', item.materialId)),
    }))
    return recordedPrints(items)
  }

  /** The business rates usage is priced at now. */
  private async rates(): Promise<PriceCalculatorSettings> {
    return {
      ...DEFAULT_PRICE_CALCULATOR_SETTINGS,
      ...(await this.repository.getSetting<Partial<PriceCalculatorSettings>>(PRICE_CALCULATOR_SETTING)),
    }
  }

  /**
   * Who a new request belongs to, apart from who makes it: the actor's own unless named. Only an admin names someone else,
   * whether another workspace member or a contact without an account.
   */
  private async requester(requested: Requester | undefined, actor: Identity) {
    const requester = requested ?? { kind: 'member', userId: actor.id }
    if (!requesterNeedsAdmin(requester, actor.id)) return requesterColumns(requester)
    this.requireAdmin(actor)
    if (requester.kind === 'member' && !(await this.repository.listPeople()).some(({ id }) => id === requester.userId)) {
      throw new Response(this.text.account.notFound, { status: 404 })
    }
    return requesterColumns(requester)
  }

  private requireAdmin(identity: Pick<Identity, 'role'>) {
    if (identity.role !== 'admin') throw new Response(this.text.access.forbidden, { status: 403 })
  }

  private async printer(id: string) {
    return (await this.repository.listInventory('printers')).find((printer) => printer.id === id)
  }

  /** The material a request may be made or changed to name, refused unless `validateRequestMaterial` accepts it. */
  private async checkedMaterial(printType: PrintType | undefined, materialId: string | null | undefined) {
    const check = validateRequestMaterial({ consumables: await this.consumables() }, printType, materialId)
    if (check.ok) return check.material?.id
    const message = {
      unknown: this.text.request.materialUnknown,
      printType: this.text.request.materialPrintType,
      archived: this.text.request.materialArchived,
    }
    throw new Response(message[check.reason], { status: 400 })
  }

  /** A repeat keeps the material of the print it repeats while that material may still be chosen. */
  private async keptMaterial(source: PrintRequest) {
    const printType = await this.requestPrintType(source)
    return validateRequestMaterial({ consumables: await this.consumables() }, printType, source.materialId).ok
      ? source.materialId
      : undefined
  }

  private async resolveTarget(
    requestedPrintType?: PrintType | null,
    printerId?: string | null,
    excludeRequestId?: string,
    modelDimensions?: import('./types').ModelDimensions,
    currentPrintType?: PrintType,
  ) {
    await this.validateTarget(requestedPrintType, printerId, currentPrintType)
    if (printerId || !requestedPrintType) {
      return { requestedPrintType: undefined, printerId: printerId ?? undefined, automaticPrinterAssignment: false }
    }
    if (normalizeBoardConfig(await this.repository.getSetting<Partial<BoardConfig>>('board')).manualPrinterAssignment) {
      return printerTarget(requestedPrintType, true, [], [])
    }
    const [profiles, requests] = await Promise.all([this.repository.listInventory('printers'), this.repository.listRequests()])
    return printerTarget(requestedPrintType, false, profiles, requests, excludeRequestId, modelDimensions)
  }

  /**
   * Places a batch of new requests, such as a store order's lines, as `resolveTarget` places one: the board, printers
   * and requests are read once, and each placement counts toward its printer's load before the next, so the batch spreads
   * across printers instead of all landing on the one least loaded before it.
   */
  private async printerPicker() {
    const [board, profiles, requests] = await Promise.all([
      this.repository.getSetting<Partial<BoardConfig>>('board'),
      this.repository.listInventory('printers'),
      this.repository.listRequests(),
    ])
    const manual = normalizeBoardConfig(board).manualPrinterAssignment === true
    const load: Pick<PrintRequest, 'id' | 'printerId' | 'counts'>[] = [...requests]
    return (printType: PrintType | undefined, copies: number) => {
      const target = printerTarget(printType, manual, profiles, load)
      if (target.printerId)
        load.push({ id: `placed-${load.length}`, printerId: target.printerId, counts: { [initialStatus().id]: copies } })
      return target
    }
  }

  private async validateTarget(requestedPrintType?: PrintType | null, printerId?: string | null, currentPrintType?: PrintType) {
    if (requestedPrintType && printerId) throw new Response(this.text.request.printerOrPrintType, { status: 400 })
    // A print keeps the type it already has, so narrowing what the workspace prints never invalidates existing prints.
    if (
      requestedPrintType &&
      requestedPrintType !== currentPrintType &&
      !(await storedWorkspacePrintTypes(this.repository)).includes(requestedPrintType)
    )
      throw new Response(this.text.request.printTypeNotOffered, { status: 400 })
    if (!printerId) return
    const printer = await this.printer(printerId)
    if (!printer) throw new Response(this.text.request.unknownPrinter, { status: 400 })
    if (printer.archived) throw new Response(this.text.request.printerArchived, { status: 400 })
  }

  private async requestPrintType(request: { requestedPrintType?: PrintType; printerId?: string }) {
    const printer = request.printerId ? await this.printer(request.printerId) : undefined
    return printer ? printer.printType : request.requestedPrintType
  }

  async notificationPreferences(identity: Identity): Promise<NotificationPreferences> {
    const preferences = await this.repository.notificationPreferences(identity.id)
    if (!preferences) throw new Response(this.text.access.forbidden, { status: 403 })
    return preferences
  }

  async setNotificationPreference(kind: NotificationKind, enabled: boolean, identity: Identity) {
    if (!(await this.repository.notificationPreferences(identity.id))) throw new Response(this.text.access.forbidden, { status: 403 })
    await this.repository.setNotificationPreference(identity.id, kind, enabled)
    this.changed('settings.changed')
    this.capture(identity.id, 'notification_preference_changed', { kind, enabled })
    return await this.notificationPreferences(identity)
  }

  /** Emails each requester about the stages their copies just reached, then pushes ready copies to their phones. */
  private async notifyReady(moves: { request: PrintRequest; to: string; count: number }[], actor: Identity) {
    await this.notifyStages(stageEmailsForMoves(moves), actor)
    const ready = moves.filter(({ to }) => isReadyStatus(to))
    if (!this.notifier || ready.length === 0 || !(await this.notifier.canSend())) return
    const requesters = readyPrintsByRequester(
      ready.flatMap(({ request, count }) =>
        request.ownerUserId ? [{ requestId: request.id, name: request.name, ownerUserId: request.ownerUserId, count }] : [],
      ),
      actor.id,
    )
    for (const [ownerUserId, prints] of requesters) {
      if (!(await this.repository.notificationPreferences(ownerUserId))?.['print-ready']) continue
      const { ownerEmail: email, ownerName: name } = ready.find(({ request }) => request.ownerUserId === ownerUserId)!.request
      void this.notifier.printsReady({ id: ownerUserId, email, name }, prints).catch(() => undefined)
    }
  }

  private async notifyReceived(id: string, actor: Identity) {
    await this.notifyStages({ stage: 'received', requestIds: [id] }, actor)
  }

  /**
   * Emails each request's requester about a stage it reached, when the workspace sends that stage's email: the member,
   * unless they made the change or turned these emails off, else the contact, unless they unsubscribed. A request emails
   * about each stage at most once a window, however many batches of copies arrive, and a failure never fails the change,
   * including a failure to read the requests it names. Saved requests are read only once their stage's email is due. The
   * ready email counts every copy then in Ready, so it stays true when the window holds back the batches that follow it.
   */
  private async notifyStages(source: StageEmailBatch | SavedRequestsStage, actor: Identity | undefined) {
    if (!this.notifier) return
    try {
      const enabled = stageEmailSettings(await this.repository.getSetting(STAGE_EMAILS_SETTING))
      const wanted = Array.isArray(source) ? source.some(({ stage }) => enabled[stage]) : enabled[source.stage]
      if (!wanted || !(await this.notifier.canEmail())) return
      const emails = Array.isArray(source) ? source : await this.savedRequestEmails(source)
      const due = emails.filter(({ stage }) => enabled[stage])
      const now = Date.now()
      for (const { request: read, stage, count } of due) {
        // Who hears is decided on the request as it is now, so a confirmation that landed during the change counts.
        const current = Array.isArray(source) ? await this.repository.getRequest(read.id) : read
        const request = current ?? read
        const recipient = stageEmailRecipient(request, actor?.id)
        if (!recipient) continue
        if (recipient.kind === 'member' && !(await this.repository.notificationPreferences(recipient.userId))?.['print-ready']) continue
        if (!(await this.repository.claimStageEmail(request.id, stage, now, STAGE_EMAIL_WINDOW_MS))) continue
        const delivery = { id: request.id, name: request.name, trackingToken: request.trackingToken, quantity: request.quantity }
        const copies = stage === 'ready' && current ? Math.max(readyCopyCount(current.counts), count) : count
        void this.notifier.stageEmail({ stage, request: delivery, count: copies, recipient, actorId: actor?.id }).catch(() => undefined)
      }
    } catch (error) {
      this.telemetry.exception(error, { event: 'stage_email_failed' })
    }
  }

  private async savedRequestEmails({ stage, requestIds }: SavedRequestsStage): Promise<StageEmailBatch> {
    const requests = await Promise.all(requestIds.map((id) => this.repository.getRequest(id)))
    return requests.filter((request) => request !== undefined).map((request) => ({ request, stage, count: request.quantity }))
  }

  private changed(event: AppEvent) {
    this.events.publish(event)
  }

  private async completeOnboardingTask(userId: string, task: OnboardingTaskId) {
    await recordOnboardingTask(this.repository, userId, task).catch(() => undefined)
  }

  private capture(identity: string, event: string, properties?: Record<string, unknown>) {
    this.telemetry.capture(identity, event, properties)
  }

  /**
   * A slicer worker's token is made by an admin, but its identity must never act as one: every method that is passed a
   * worker's identity refuses it but the ones in `ESTIMATE_WORKER_METHODS`, so a method added later stays closed to
   * workers until it is listed there. A method that takes no identity cannot tell who calls it.
   */
  static {
    const prototype = this.prototype as unknown as Record<string, unknown>
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const method = Object.getOwnPropertyDescriptor(prototype, name)?.value
      if (name === 'constructor' || ESTIMATE_WORKER_METHODS.has(name) || typeof method !== 'function') continue
      const asynchronous = method instanceof AsyncFunction
      prototype[name] = function (this: STLQuestService, ...args: unknown[]) {
        if (!args.some(isEstimateWorker)) return method.apply(this, args)
        const refusal = new Response(this.text.access.forbidden, { status: 403 })
        if (asynchronous) return Promise.reject(refusal)
        throw refusal
      }
    }
  }
}

type StageEmailBatch = { request: PrintRequest; stage: StageEmail; count: number }[]
/** Requests already saved that reached a stage as a whole, which the email counts every copy of. */
type SavedRequestsStage = { stage: 'received' | 'archived'; requestIds: string[] }

function unique<T extends string | undefined>(values: T[]) {
  return [...new Set(values)]
    .filter((value): value is Exclude<T, undefined> => value !== undefined)
    .sort((left, right) => left.localeCompare(right))
}

function filterAndSortEstimates(requests: PublicPrintRequest[], filters: RequestFilters) {
  const hasMaterialRange = filters.minEstimatedMaterial !== undefined || filters.maxEstimatedMaterial !== undefined
  const filtered = !hasMaterialRange
    ? requests
    : requests.filter((request) => {
        const material = effectiveEstimate(request, 'material')
        return (
          Number.isFinite(material) &&
          material >= (filters.minEstimatedMaterial ?? 0) &&
          material <= (filters.maxEstimatedMaterial ?? Number.POSITIVE_INFINITY)
        )
      })
  const sort = filters.sort
  if (!sort?.startsWith('material-') && !sort?.startsWith('time-')) return filtered
  const field = sort.startsWith('material-') ? 'material' : 'time'
  const direction = sort.endsWith('-asc') ? 1 : -1
  return [...filtered].sort((left, right) => {
    const leftValue = effectiveEstimate(left, field)
    const rightValue = effectiveEstimate(right, field)
    if (!Number.isFinite(leftValue)) return Number.isFinite(rightValue) ? 1 : right.createdAt - left.createdAt
    if (!Number.isFinite(rightValue)) return -1
    return (leftValue - rightValue) * direction || right.createdAt - left.createdAt
  })
}

function effectiveEstimate(request: PublicPrintRequest, field: 'material' | 'time') {
  return field === 'material'
    ? (request.estimatedMaterialOverride ?? request.automaticEstimatedMaterial ?? Number.POSITIVE_INFINITY)
    : (request.estimatedPrintMinutesOverride ?? request.automaticEstimatedPrintMinutes ?? Number.POSITIVE_INFINITY)
}

/**
 * Where a new request without a chosen printer goes: unassigned without a print type, waiting for an admin when the
 * board assigns printers by hand, else on the least-loaded printer of its type that fits, or unassigned when none does.
 */
function printerTarget(
  printType: PrintType | undefined,
  manual: boolean,
  profiles: PrinterProfile[],
  requests: Pick<PrintRequest, 'id' | 'printerId' | 'counts'>[],
  excludeRequestId?: string,
  modelDimensions?: import('./types').ModelDimensions,
) {
  if (!printType) return { requestedPrintType: undefined, printerId: undefined, automaticPrinterAssignment: false }
  const automatic = manual ? undefined : automaticallyAssignedPrinter(profiles, requests, printType, excludeRequestId, modelDimensions)
  return automatic
    ? { requestedPrintType: undefined, printerId: automatic.id, automaticPrinterAssignment: true }
    : { requestedPrintType: printType, printerId: undefined, automaticPrinterAssignment: true }
}

/**
 * What a store line prints on: the product's material, or else the one its options name, with that material's print
 * type, or the workspace's only print type. A material the workspace no longer prints with is left out, never refused,
 * since a refused delivery only comes back.
 */
function storeLineTarget(line: StoreOrderLine, consumableId: string | undefined, consumables: Consumable[], offered: PrintType[]) {
  const usable = consumables.filter(
    (consumable): consumable is typeof consumable & { kind: PrintType } =>
      !consumable.archived && isPrintType(consumable.kind) && offered.includes(consumable.kind),
  )
  const material = usable.find(({ id }) => id === consumableId) ?? lineMaterial(line, usable)
  return { printType: material?.kind ?? (offered.length === 1 ? offered[0] : undefined), materialId: material?.id }
}
