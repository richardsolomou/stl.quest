import type { ModelFormat } from './assetKeys'
import type { ApiToken, ApiTokenScope } from './apiTokens'
import type { StoragePlan } from './plans'
import type { NotificationKind, NotificationPreferences } from './notifications'
import type { StageEmail, StageEmailRecipient } from './stageEmails'
import type { OnboardingProgress } from './onboarding'
import type { Locale } from './i18n/locales'
import type { MaintenanceTotals } from './maintenance'
import type { StockTotal, UsageEvent, UsageFilters } from './usage'
import type { InventoryItems, InventoryKind } from './inventory'
import type { QuotingPreset } from './quotingPresets'
import type { EstimateCandidate, EstimateClaim, EstimateFailureCode, EstimateJob, EstimateJobCount } from './slicerEstimates'
import type { GuestEstimate } from './slicerQuotes'
import type { RecentStockUse } from './shopping'
import type { InventoryReferences } from './inventoryDeletion'
import type { GuestUpload, GuestUploadMeasurement, GuestUploadReservation, PublicAdmission, StoredQuote } from './requestForm'
import type { RequestContact } from './tracking'
import type { Plate, PlateItem, PlateMaterialUse, PlateRecording, PlateRunStage } from './plates'
import type { EstimateTimeSource, RecordedPlateItem } from './estimateCalibration'
import type { PrintJob, PrintJobChanges, PrintSkips } from './printJobs'
import type { PriceCalculatorCurrency } from './priceCalculator'
import type { ChargedPrint } from './spend'
import type { CopyStageChange } from './report'
import type { SpoolmanChange, SpoolmanLink, SpoolmanSpool } from './spoolman'
import type { SpoolmanRestock, SpoolmanRestockResult } from './spoolmanRestocks'
import type { PendingOrder, ReceivedOrder } from './orders/pendingOrders'
import type { SlicerId } from './slicers'
import type { Consumable } from './consumables'
import type { Store } from './stores'
import type {
  RequestStoreOrder,
  StoreConnectionView,
  StoreModelView,
  StoreOrder,
  StoreProductLink,
  StoreProductView,
  StoreProvider,
} from './storeOrders'
import type { NewWebhookEndpoint, WebhookDeliveryLogEntry, WebhookEndpoint, WebhookEventType, WebhookTestData } from './webhooks'

export type Role = 'admin' | 'requester'
export type AccountRole = 'super_admin' | 'requester'
export const WORKSPACE_ROLES = ['owner', 'admin', 'member'] as const
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number]
export type AssignableWorkspaceRole = Exclude<WorkspaceRole, 'owner'>
export const PRINT_TYPES = ['resin', 'filament'] as const
export type PrintType = (typeof PRINT_TYPES)[number]

export function isPrintType(value: unknown): value is PrintType {
  return (PRINT_TYPES as readonly unknown[]).includes(value)
}

export type WorkspaceSummary = {
  id: string
  name: string
  slug: string
  role: WorkspaceRole
}

export type Identity = {
  id: string
  email: string
  name: string
  image?: string
  role: Role
  workspaceRole?: WorkspaceRole
  workspaceId?: string
  workspaceSlug?: string
  twoFactorEnabled?: boolean
  impersonatedBy?: string
  superAdmin?: boolean
  /** The user's chosen interface language; undefined follows the browser. */
  locale?: Locale
  /**
   * Set on the identity a slicer worker's token acts with: only the estimate methods of `STLQuestService` take it, and
   * every other method it is passed to refuses it. A method that takes no identity cannot tell, so the estimate scope of
   * the routes still decides what a worker reaches.
   */
  estimateWorker?: true
}

export type Account = Pick<Identity, 'id' | 'email' | 'name' | 'image'> & {
  role: AccountRole
  createdAt: number
  updatedAt: number
  lastOnlineAt?: number
  workspaceCount: number
  plan?: StoragePlan
  managedStorageUsedBytes?: number
  managedStorageQuotaBytes?: number
  managedStorageWorkspaceCount?: number
}

export type Person = { id: string; name: string; color?: string }
export type PrinterSummary = {
  id: string
  name: string
  printType: PrintType
}
export type ModelDimensions = { widthMm: number; depthMm: number; heightMm: number }
export type PrinterProfile = PrinterSummary & {
  presetId?: string
  widthMm?: number
  depthMm?: number
  heightMm?: number
  /** For wear: what the printer cost and how many print hours it lasts. */
  purchasePrice?: number
  lifespanHours?: number
  /** The calendar day it was bought (`YYYY-MM-DD`), for its age. */
  purchasedOn?: string
  /** What a printer without a catalogue model draws while printing; a catalogue model's own power is used otherwise. */
  powerWatts?: number
  /** The grams per hour an operator pinned for a filament printer's estimates, in place of what its plates measured. */
  pinnedGramsPerHour?: number
  /** Catalogue equipment bolted onto this printer, such as a pulsing release module, whose printing power adds to its own. */
  addOnPresetIds?: string[]
  /** Which slicer this printer's files open in (see `SLICERS`). */
  slicer?: SlicerId
  archived?: boolean
}

export type Invite = {
  id: string
  workspaceId?: string
  role: Role
  label?: string
  recipientEmail?: string
  createdAt: number
  expiresAt: number
  usedAt?: number
}

export type PrintRequest = {
  id: string
  /** Counts up per workspace and makes the request's tag (see `requestTag`). */
  number: number
  name: string
  fileName?: string
  filePath?: string
  quantity: number
  /** The member who asked for the print, or null when a contact without an account did. */
  ownerUserId: string | null
  /** The requester's email and name: the member's, or the contact's when there is no member. */
  ownerEmail: string
  ownerName: string
  /** Who asked for the print when they have no account; a request has either this or an owner, never neither. */
  contact: RequestContact | null
  /** When the contact stopped emails about this request; changing the contact's address starts them again. */
  contactUnsubscribedAt?: number
  /** The secret in the request's public tracking link (see `trackingPath`). */
  trackingToken: string
  counts: Record<string, number>
  orders: Record<string, number | undefined>
  completedAt?: number
  archivedAt?: number
  /** When the request was last moved back from the archive; automatic archiving waits its full delay again from here. */
  unarchivedAt?: number
  notes?: string
  sourceUrl?: string
  sourceImageUrl?: string
  sourceImagePath?: string
  thumbnailPath?: string
  previewPath?: string
  /** The STL tessellated from a CAD model, which stands in for it wherever a mesh is needed. */
  meshPath?: string
  hasThumbnail: boolean
  requestedPrintType?: PrintType
  printerId?: string
  automaticPrinterAssignment?: boolean
  /** The resin or filament it is made in (see `requestMaterial`); without one, the first active material of its print type. */
  materialId?: string
  modelDimensions?: ModelDimensions
  modelVolumeMm3?: number
  modelSurfaceAreaMm2?: number
  estimatedMaterialOverride?: number
  estimatedPrintMinutesOverride?: number
  /** What the customer was charged, recorded by an admin; only admins see it. */
  charged?: PrintCharge
  /** How it came in from outside the workspace; undefined for a member's request. */
  intake?: RequestIntake
  /** The estimate the public form showed its requester, when it showed one. */
  quote?: StoredQuote
  /** For a public request: whether its address is confirmed, by the contact with this request's own link or by an admin who set it. */
  contactConfirmed?: boolean
  createdAt: number
  updatedAt: number
}

/** How a request came in from outside the workspace: through its public request form. */
export type RequestIntake = 'public_form'

export type PrintCharge = { amount: number; currency: PriceCalculatorCurrency }

export type PrintGroupItem = { requestId: string; status: string; count: number; order: number }
export const printGroupColors = [
  'blue',
  'green',
  'amber',
  'violet',
  'rose',
  'cyan',
  'orange',
  'lime',
  'fuchsia',
  'sky',
  'teal',
  'indigo',
] as const
export type PrintGroupColor = (typeof printGroupColors)[number]
/** Adds and removes tags on the listed copies, optionally creating one new tag; each item is one request's copies in one stage. */
export type CopyTagEdit = {
  createTagName?: string
  addTagIds: string[]
  removeTagIds: string[]
  items: { requestId: string; status: string; count: number }[]
}
export type PrintGroup = {
  id: string
  name: string
  color: PrintGroupColor
  parentId?: string
  status: string
  items: PrintGroupItem[]
  createdAt: number
  updatedAt: number
}

export function requestQueueOrder(request: Pick<PrintRequest, 'orders' | 'createdAt'>, status: string) {
  return request.orders[status] ?? -request.createdAt
}

export type PublicPrintRequest = Omit<
  PrintRequest,
  | 'fileName'
  | 'filePath'
  | 'ownerUserId'
  | 'ownerEmail'
  | 'ownerName'
  | 'sourceImageUrl'
  | 'sourceImagePath'
  | 'thumbnailPath'
  | 'previewPath'
  | 'meshPath'
  | 'requestedPrintType'
  | 'automaticPrinterAssignment'
  | 'modelDimensions'
  | 'modelVolumeMm3'
  | 'modelSurfaceAreaMm2'
  | 'materialId'
  | 'contact'
  | 'contactUnsubscribedAt'
  | 'trackingToken'
> & {
  /** A member's user ID, or `contact:<ID of the contact's first request>`, shared by all of one contact's requests. */
  requesterId: string
  /** Only admins see who a contact is beyond their name. */
  contact?: RequestContact
  /** Only admins see whether the contact stopped stage emails about this request. */
  contactUnsubscribedAt?: number
  /** Only for admins and the requester, who can share the tracking link. */
  trackingToken?: string
  requesterImage?: string
  requesterName: string
  mine: boolean
  canEdit: boolean
  canDelete: boolean
  canArchive: boolean
  hasFile: boolean
  modelFormat?: ModelFormat
  hasSourceImage: boolean
  hasPreview: boolean
  hasMesh: boolean
  printType?: PrintType
  requestedPrintType?: PrintType
  printer?: PrinterSummary
  /** The material the request names; null means the first active material of its print type. */
  material: { id: string } | null
  fitState?: 'pending' | 'selected_printer' | 'another_compatible_printer' | 'none'
  automaticEstimatedMaterial?: number
  automaticEstimatedPrintMinutes?: number
  /** Where the automatic print time came from: the printer's recorded plates, an operator's pinned rate, or the default curve. */
  automaticEstimateTimeSource?: EstimateTimeSource
  estimatedMaterialUnit?: 'g' | 'ml'
  estimateGeometryStatus?: AssetGenerationJob['status']
  estimateGeometryFailure?: AssetGenerationFailureKind
  groups: { id: string; name: string; color: PrintGroupColor; parentId?: string; status: string; count: number }[]
}

export type AssetGenerationStage = 'geometry' | 'thumbnail' | 'preview'
/**
 * `storage` failures are requeued once storage is healthy; `quota` ones, whose write a full storage allowance refused,
 * once the allowance has room for it. `permanent` ones stay terminal, and so do `too_large` ones, whose source is bigger
 * than the generation memory budget lets its format convert.
 */
export type AssetGenerationFailureKind = 'permanent' | 'storage' | 'quota' | 'too_large'
export type AssetGenerationOutcome =
  | { status: 'ready' | 'skipped'; path?: string; error?: string }
  | { status: 'failed'; error: string; failureKind: Exclude<AssetGenerationFailureKind, 'quota'> }
  /** `requiredBytes` is the room the refused write needed. */
  | { status: 'failed'; error: string; failureKind: 'quota'; requiredBytes: number }
export type AssetGenerationJob = {
  requestId: string
  stage: AssetGenerationStage
  status: 'pending' | 'running' | 'ready' | 'skipped' | 'failed'
  error?: string
  failureKind?: AssetGenerationFailureKind
  queuedAt: number
  startedAt?: number
  finishedAt?: number
}

export const REQUEST_SORTS = [
  'fair',
  'updated-desc',
  'updated-asc',
  'created-desc',
  'created-asc',
  'name-asc',
  'name-desc',
  'quantity-desc',
  'quantity-asc',
  'material-desc',
  'material-asc',
  'time-desc',
  'time-asc',
  'archived-desc',
  'archived-asc',
] as const
export type RequestSort = (typeof REQUEST_SORTS)[number]

export type BoardSort = RequestSort | 'round-robin'

export type RequestFilters = {
  query?: string
  requester?: string
  minQuantity?: number
  maxQuantity?: number
  minEstimatedMaterial?: number
  maxEstimatedMaterial?: number
  createdAfter?: number
  createdBefore?: number
  updatedAfter?: number
  updatedBefore?: number
  hasNotes?: boolean
  hasSource?: boolean
  hasThumbnail?: boolean
  hasPreview?: boolean
  printType?: PrintType
  printerId?: string | null
  sort?: RequestSort
  /** Archive view: only archived requests. Without it, archived requests are excluded. */
  archived?: boolean
}

export type RequestFacets = {
  requesters: { value: string; label: string; count: number }[]
  total: number
  available: number
}

export type RequestQuery = {
  filters?: RequestFilters
  visibleToUserId?: string
  ownerUserId?: string
  searchPrivateMetadata?: boolean
  /** Include archived requests regardless of filters (administrative sweeps). */
  includeArchived?: boolean
}

export type RequestQueryResult = { requests: PrintRequest[]; facets: RequestFacets }
export type PublicRequestQueryResult = { requests: PublicPrintRequest[]; groups: PrintGroup[]; facets: RequestFacets }

/** What a workspace member may see on the board: only their own requests, or all of them. */
export type MemberRequestVisibility = 'own' | 'all'

export type BoardConfig = {
  privateRequests: boolean
  /** Per-member overrides of the workspace default, keyed by user id. Absent members follow the default. */
  memberVisibility: Record<string, MemberRequestVisibility>
  /** Archive requests this many days after every copy is Ready. Absent means off. */
  autoArchiveDays?: number
  /** Prints wait on their print type until someone picks a printer. Absent means printers are assigned automatically. */
  manualPrinterAssignment?: true
}

export type NewPrintRequest = Pick<
  PrintRequest,
  | 'name'
  | 'fileName'
  | 'filePath'
  | 'quantity'
  | 'ownerUserId'
  | 'notes'
  | 'sourceUrl'
  | 'sourceImageUrl'
  | 'sourceImagePath'
  | 'thumbnailPath'
  | 'previewPath'
  | 'meshPath'
  | 'printerId'
  | 'requestedPrintType'
  | 'automaticPrinterAssignment'
  | 'materialId'
> & { contact?: RequestContact | null; publicIntake?: PublicIntake }

/**
 * What a request taken through the public form stores beyond any other: its quote, and a hash of the token in the
 * confirmation link its contact is emailed, kept until the link is used.
 */
export type PublicIntake = { quote?: StoredQuote; confirmationTokenHash?: string }

/** A store connection as stored: `credentialsJson` is encrypted and only the server reads it. */
export type StoreConnectionRecord = {
  id: string
  provider: StoreProvider
  shop: string
  credentialsJson: string
  webhookId?: string
}

export type MoveOperation = {
  kind: 'move'
  requestId: string
  fromStatus: string
  toStatus: string
  count: number
  order?: number
  movedAt?: number
  sourcePath: string
  destinationPath: string
}

export type DeleteOperation = {
  kind: 'delete'
  requestId: string
  ownerUserId?: string
  purgeBeforeDelete?: boolean
  assets: { originalPath: string; trashPath: string }[]
}

export type UploadOperation = {
  kind: 'upload'
  uploadId: string
  ownerId: string
  requestId: string
  partPath: string
  destinationPath: string
  request: Omit<NewPrintRequest, 'filePath' | 'previewPath' | 'thumbnailPath'>
}

/** Puts a model file on an existing request, so its assets land the same way an upload's do. */
export type AttachOperation = {
  kind: 'attach'
  uploadId: string
  ownerId: string
  requestId: string
  partPath: string
  destinationPath: string
  fileName: string
  /** Set when the file replaces one the request already had: the assets it supersedes, staged for the trash. */
  replaced?: { originalPath: string; trashPath: string }[]
}

export type RepeatOperation = {
  kind: 'repeat'
  requestId: string
  newRequestId: string
  sourcePath: string
  destinationPath: string
  request: Omit<NewPrintRequest, 'filePath' | 'previewPath' | 'thumbnailPath'>
}

/** Puts a copy of another request's model on a request that has none, such as one made from a store order. */
export type CopyModelOperation = {
  kind: 'copyModel'
  requestId: string
  sourceRequestId: string
  sourcePath: string
  destinationPath: string
  fileName: string
}

/**
 * Puts a visitor's measured upload to the public form on the request they submitted with it. The guest upload is claimed
 * when the operation begins, so the expiry sweep leaves its file alone, and the request is stored once the model is in place.
 */
export type GuestUploadOperation = {
  kind: 'guestUpload'
  uploadId: string
  requestId: string
  partPath: string
  destinationPath: string
  request: Omit<NewPrintRequest, 'filePath' | 'previewPath' | 'thumbnailPath'> & { fileName: string; publicIntake: PublicIntake }
}

export type OperationPayload =
  | MoveOperation
  | DeleteOperation
  | UploadOperation
  | AttachOperation
  | RepeatOperation
  | CopyModelOperation
  | GuestUploadOperation
export type PendingOperation = {
  id: string
  state: 'prepared' | 'assets_moved' | 'committed'
  payload: OperationPayload
  /** When the journal row last changed, as it was read; a run claims the row by changing it from this value. */
  updatedAt?: number
}

export type NewPlate = {
  id: string
  printerId?: string
  otherStuff: boolean
  items: PlateItem[]
  stage?: PlateRunStage
  createdAt: number
}

/**
 * Moves `count` copies of a print between stages with the tags they carry. Naming `tagIds` moves copies of the board
 * card carrying exactly those tags (an empty list is the untagged card); omitting it moves copies of any cards, those
 * with the fewest tags first.
 */
export type CopyMove = {
  id: string
  from: string
  to: string
  count: number
  tagIds?: string[]
  filePath?: string
  order?: number
  movedAt?: number
}

interface RepositoryShape {
  listRequests(): PrintRequest[]
  queryRequests(query?: RequestQuery): RequestQueryResult
  getRequest(id: string): PrintRequest | undefined
  rotateTrackingToken(id: string): string | undefined
  /**
   * Each contact email's first request ID, which stands for that contact wherever requests are grouped by requester: it
   * stays put while that request exists and says nothing about the email.
   */
  contactRequesterKeys(): Map<string, string>
  /**
   * Takes the request's turn to send `stage`'s email at `now`: true when it had not sent one in the last `windowMs`, so of
   * any number of concurrent callers, one sends. The request must exist.
   */
  claimStageEmail(requestId: string, stage: StageEmail, now: number, windowMs: number): boolean
  /** Stops stage emails to the request's contact while it still has the address `email`; false when it no longer does. */
  unsubscribeContact(requestId: string, email: string, now: number): boolean
  listGroups(): PrintGroup[]
  getGroup(id: string): PrintGroup | undefined
  createGroup(
    name: string,
    status: string,
    color: PrintGroupColor,
    items: Omit<PrintGroupItem, 'order' | 'status'>[],
    parentId?: string,
  ): string
  updateGroup(id: string, fields: { name?: string; color?: PrintGroupColor; parentId?: string | null }): void
  updateCopyTags(edit: Omit<CopyTagEdit, 'createTagName'>, createTag?: { name: string; color: PrintGroupColor }): string | undefined
  deleteGroup(id: string): void
  reorderGroupItem(groupId: string, status: string, requestId: string, targetRequestId: string, edge: 'before' | 'after'): void
  moveGroup(id: string, from: string, to: string, inputs: CopyMove[]): void
  createRequest(request: NewPrintRequest): string
  createUploadSession(
    uploadId: string,
    ownerId: string,
    expiresAt: number,
    maxIncomplete: number,
    idleBefore?: number,
  ): { fresh: boolean; completedRequestId?: string }
  reserveUpload(
    uploadId: string,
    ownerId: string,
    bytes: number,
    expiresAt: number,
    limits: { count: number; bytes: number; managedBytes?: number },
  ): boolean
  expireUploads(now: number): string[]
  /**
   * Records a visitor's upload to the public form, unless the workspace already holds `limits` of unexpired ones, or
   * `client` already holds `limits.perClient` of them.
   */
  reserveGuestUpload(
    upload: Omit<GuestUpload, 'measurement'> & { client: string },
    limits: { uploads: number; bytes: number; perClient: number },
  ): GuestUploadReservation
  /** Moves an unmeasured upload's expiry out to `expiresAt`, never sooner; false when it expired or was removed. A measured one keeps its own. */
  keepGuestUploadAlive(id: string, now: number, expiresAt: number): boolean
  /** Stores what the asset worker measured and its new expiry; false when the upload expired or was removed meanwhile. */
  measureGuestUpload(id: string, measurement: GuestUploadMeasurement, now: number, expiresAt: number): boolean
  /** The visitor's upload while it has not expired. */
  guestUpload(id: string, now: number): GuestUpload | undefined
  removeGuestUpload(id: string): void
  /** Deletes the workspace's expired guest uploads and returns their ids, so their files can be removed. */
  expireGuestUploads(now: number): string[]
  /**
   * Whether a public submission from `email` may be stored now, as `beginGuestUploadOperation` and `createPublicRequest`
   * decide it; read without the workspace lock, so only a hint that spares work a submission would be refused for.
   */
  publicAdmission(email: string, now: number, dailyLimit: number): PublicAdmission
  /** Stores a public request with a link for its model, under the workspace lock, unless `publicAdmission` refuses it. */
  createPublicRequest(
    request: NewPrintRequest & { publicIntake: PublicIntake; contact: RequestContact },
    now: number,
    dailyLimit: number,
  ): { status: 'created'; id: string } | Exclude<PublicAdmission, { status: 'admitted' }>
  /**
   * Claims a measured, unexpired guest upload for a public request and journals the operation that stores it, under the
   * workspace lock, unless `publicAdmission` refuses it; `expired` once the upload is gone or was never measured.
   */
  beginGuestUploadOperation(
    id: string,
    payload: GuestUploadOperation,
    now: number,
    dailyLimit: number,
  ): { status: 'begun' } | { status: 'expired' } | Exclude<PublicAdmission, { status: 'admitted' }>
  /** Stores the journaled public request; `forgetConfirmation` stores it without its token hash, since no email went out. */
  completeGuestUploadOperation(id: string, options?: { forgetConfirmation?: boolean }): string
  /** Marks a public request's contact confirmed and forgets its token, answering its id; undefined when no unconfirmed request holds that hash. */
  confirmPublicRequest(tokenHash: string, now: number): string | undefined
  /** Forgets a public request's token hash once its confirmation email could not go out, so it holds its address no longer. */
  forgetPublicConfirmation(requestId: string): void
  activeUploadIds(now: number): Set<string>
  hasActiveUploads(now: number): boolean
  incompleteUploadStats(now: number): { count: number; bytes: number }
  reconcileManagedStorageUsage(persistedBytes: number): void
  reserveManagedAssetBytes(bytes: number, quota: number): boolean
  finishManagedAssetReservation(reservedBytes: number, persistedDelta: number): void
  beginManagedUploadFinalize(uploadId: string): number
  finishManagedUploadFinalize(uploadId: string, persistedDelta: number): void
  managedStorageRemaining(quota: number, owner?: string): number
  managedStorageEntitlementCount(ownerId: string): number
  managedStoragePlan(ownerId?: string): StoragePlan
  managedStorageOwnerId(): string | undefined
  claimManagedStorage(ownerId: string, workspaceLimit: number): boolean
  releaseManagedStorage(): void
  workspaceOwnerId(): string | undefined
  managedStorageEligible(ownerId: string, workspaceLimit: number): boolean
  uploadIdsOwnedBy(ownerId: string): string[]
  refreshUploadSession(uploadId: string, ownerId: string, expiresAt: number, size: number): boolean
  canCancelUpload(uploadId: string, ownerId: string): boolean
  releaseUploadSession(uploadId: string, ownerId: string): void
  deleteUploadSessions(ownerId: string): void
  getCompletedUpload(uploadId: string, ownerId: string): string | undefined
  updateRequestFilePath(id: string, previousPath: string, nextPath: string): boolean
  moveCopies(input: CopyMove): void
  /** Moves every copy move together, all or nothing; several moves may take different cards of one print and stage. */
  moveCopiesBatch(inputs: CopyMove[]): void
  reorderRequest(id: string, order: number): void
  updateRequest(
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
      /** A contact request's new name and address; a new address clears the contact's unsubscribe. */
      contact?: RequestContact
    },
  ): void
  deleteRequest(id: string): void
  setRequestsArchived(ids: string[], archivedAt: number | null): void
  /** Locks the requests, then archives those `due` still selects, so a concurrent move or sweep cannot interleave. */
  archiveRequestsStillDue(
    ids: string[],
    archivedAt: number,
    due: (requests: Pick<PrintRequest, 'id' | 'counts' | 'completedAt' | 'archivedAt' | 'unarchivedAt'>[]) => string[],
  ): string[]
  /** Deletes `count` copies carrying exactly `tagIds` (none when omitted) from each print and stage, all or nothing. */
  deleteCopiesBatch(inputs: { id: string; status: string; count: number; tagIds?: string[]; deleteRequest: boolean }[]): void
  requestsNeedingAssets(): string[]
  assetGenerationCandidates(afterId: string | undefined, limit: number): string[]
  queueAssetGeneration(id: string): void
  requeueAssetGeneration(id: string, stages: AssetGenerationStage[]): void
  startAssetGeneration(id: string, stages: AssetGenerationStage[]): void
  /**
   * Given the model file the pass read, it records nothing, and leaves the stage as it is, once the request holds another.
   * True when it recorded the outcome; a pass whose outcome went unrecorded owns the file it wrote.
   */
  finishAssetGeneration(id: string, stage: AssetGenerationStage, outcome: AssetGenerationOutcome, sourcePath?: string): boolean
  listAssetGenerationJobs(stage?: AssetGenerationStage): AssetGenerationJob[]
  assetGenerationJobs(id: string): AssetGenerationJob[]
  requeueInterruptedAssetGeneration(): void
  /** Requests with a stage that failed on storage, ordered by their latest failure so a stuck print cannot starve the rest. */
  storageFailedAssetGenerationRequests(limit: number): string[]
  /** Requeues storage-failed stages for the given requests, or for every request when none are given. */
  requeueStorageFailedAssetGeneration(requestIds?: string[]): void
  /** Requests a full allowance refused a write whose bytes now fit in `room`, ordered as the storage failures are. */
  quotaFailedAssetGenerationRequests(room: number, limit: number): { requestId: string; requiredBytes: number }[]
  requeueQuotaFailedAssetGeneration(requestIds: string[]): void
  /**
   * Records a model's measurements. Given the stages a generation pass started, it writes nothing once any of them is back
   * to pending, as a model replaced mid-pass leaves them, so a pass over the old model can't describe the new one. Given
   * the model file the pass read, it writes nothing once the request holds another.
   */
  setModelDimensions(
    id: string,
    dimensions: ModelDimensions,
    volumeMm3?: number,
    surfaceAreaMm2?: number,
    pass?: AssetGenerationStage[],
    sourcePath?: string,
  ): void
  completeAssetGeneration(id: string, generated: { thumbnailPath?: string; previewPath?: string }): void
  recordSourceImagePath(id: string, path: string | null): void
  listPeople(): Person[]
  /** Returns whether a membership was removed; a non-member is a no-op. */
  removeWorkspaceMember(userId: string): boolean
  /** Returns whether a membership was created; an existing membership keeps its role. */
  addWorkspaceMember(userId: string, role: WorkspaceRole): boolean
  listUsers(): Identity[]
  listMemberActivity(): { userId: string; lastActiveAt: number }[]
  recordMemberActivity(userId: string, now: number): void
  listAccounts(): Account[]
  userExists(userId: string): boolean
  accountExists(email: string): boolean
  createInvite(invite: { id: string; tokenHash: string; role: Role; label?: string; recipientEmail?: string; expiresAt: number }): void
  listInvites(): Invite[]
  findInvite(tokenHash: string): Invite | undefined
  claimInvite(tokenHash: string, now: number): Invite | undefined
  completeInvite(id: string, userId: string): void
  deleteInvite(id: string): void
  /** The workspace's API tokens, oldest first, each with the member it acts as. */
  listApiTokens(): ApiToken[]
  /** Stores a new token by the hash of its secret, unless the workspace already holds `maxTokens` tokens. */
  createApiToken(
    token: { id: string; name: string; scope: ApiTokenScope; tokenHash: string; createdBy: string },
    now: number,
    maxTokens: number,
  ): boolean
  /** Deletes a token, after which its secret no longer authenticates; false when the workspace holds no such token. */
  revokeApiToken(id: string): boolean
  spoolmanConnection(): { createdAt: number; receivedAt?: number } | undefined
  /** Stores the hash of a new token, which replaces the old one and keeps the spools already received. */
  connectSpoolman(tokenHash: string, now: number): void
  /** Forgets the token and every spool received with it; links to library filaments stay. */
  disconnectSpoolman(): void
  listWebhookEndpoints(): WebhookEndpoint[]
  /** False when the workspace already has the most endpoints it may. */
  createWebhookEndpoint(endpoint: NewWebhookEndpoint, now: number): boolean
  updateWebhookEndpoint(id: string, changes: { events?: WebhookEventType[]; enabled?: boolean }, now: number): boolean
  deleteWebhookEndpoint(id: string): boolean
  listWebhookDeliveries(endpointId: string, limit: number): WebhookDeliveryLogEntry[]
  /** False when the endpoint is gone or switched off. */
  queueWebhookTestEvent(endpointId: string, data: WebhookTestData, now: number): boolean
  /** False unless the delivery exists and has failed. */
  resendWebhookDelivery(id: string, now: number): boolean
  listSpoolmanSpools(): SpoolmanSpool[]
  /**
   * Applies what Spoolman sent and stamps when it arrived, unless the workspace has disconnected meanwhile or a new spool
   * would take it past `maxSpools`; `first` says whether it is the first since connecting.
   */
  receiveSpoolman(
    change: SpoolmanChange,
    now: number,
    maxSpools: number,
  ): { received: false; full?: boolean } | { received: true; first: boolean }
  listSpoolmanLinks(): SpoolmanLink[]
  /** Links the Spoolman filament to a library filament or to none, or with no link hands it back to matching. */
  setSpoolmanLink(filamentId: number, link: { consumableId: string | null } | undefined, now: number): void
  /** Spools to add to Spoolman, newest first. */
  listSpoolmanRestocks(): SpoolmanRestock[]
  /**
   * Queues spools for the bridge to add to Spoolman, keeping at most `limit` of those already added; queues none when
   * the workspace is not connected or more than `limit` would wait.
   */
  queueSpoolmanRestocks(restocks: SpoolmanRestock[], limit: number): 'queued' | 'disconnected' | 'full'
  /** Records what the bridge did with a spool not yet added; false when there is none such. */
  settleSpoolmanRestock(result: SpoolmanRestockResult, now: number): boolean
  /** Queues a spool Spoolman refused again; false when it did not fail. */
  retrySpoolmanRestock(id: string, now: number): boolean
  deleteSpoolmanRestock(id: string): boolean
  listStoreConnections(): StoreConnectionView[]
  /** False, keeping nothing, when the workspace already has a connection to the same store. */
  createStoreConnection(connection: StoreConnectionRecord, now: number): boolean
  /** The connection with its encrypted credentials, for removing its webhook. */
  storeConnection(id: string): StoreConnectionRecord | undefined
  deleteStoreConnection(id: string): boolean
  setStoreProductLink(connectionId: string, link: StoreProductLink, now: number): void
  storeProductLink(connectionId: string, productId: string): StoreProductLink | undefined
  /** How many store products keep one of these requests as their model, printed or not. */
  countStoreProductsWithModel(requestIds: string[]): number
  /** The products that arrived in each connection's orders, newest title first. */
  listStoreProducts(): StoreProductView[]
  /** Every request with a model file, archived ones included, that a store product can print: newest first. */
  listStoreModels(): StoreModelView[]
  /**
   * Records the order's lines that were not recorded before, so a replayed delivery records nothing, and makes the
   * request `lineRequests` names for each new line in the same transaction. Returns the new lines, with their requests.
   */
  recordStoreOrder(
    connectionId: string,
    order: StoreOrder,
    lineRequests: ReadonlyMap<string, NewPrintRequest>,
    now: number,
  ): { lineId: string; requestId?: string }[]
  /** Requests made from the product's order lines that still have no model, oldest first. */
  storeRequestsWaitingForModel(connectionId: string, productId: string): string[]
  /** The store and order number a request's order line came from, when a store order made it. */
  requestStoreOrder(requestId: string): RequestStoreOrder | undefined
  /** Orders received after `since` that wait to be confirmed, newest first. */
  listPendingOrders(since: number): PendingOrder[]
  /** Stores an order to confirm; false, storing nothing, when the workspace already has one from the same message. */
  receivePendingOrder(order: ReceivedOrder): boolean
  /** An order received after `since` that nobody confirmed or discarded yet. */
  pendingOrder(id: string, since: number): PendingOrder | undefined
  /**
   * Resolves an order received after `since` and records `events` in the same transaction, so a restock and the order
   * it confirms commit together; false, writing nothing, when the order is gone or another caller resolved it first. A
   * resolved order loses its lines but keeps its message ID until it expires, so the same email is not received again.
   */
  resolvePendingOrder(id: string, since: number, now: number, events?: UsageEvent[]): boolean
  /** Deletes the orders received at or before `before`, resolved or not, returning how many. */
  prunePendingOrders(before: number): number
  getSetting<T>(key: string): T | undefined
  listAssetMigrations(): string[]
  recordAssetMigration(id: string): void
  setSetting(key: string, value: unknown): void
  setSettings(values: Record<string, unknown>, deleteKeys?: string[]): void
  setSettingsAndReleaseManagedStorage(values: Record<string, unknown>, deleteKeys?: string[]): void
  deleteSetting(key: string): void
  /** Appends every event in one transaction. */
  appendUsageEvents(events: UsageEvent[]): void
  /** Appends, in one transaction, the events of prints that still have no live usage, and returns those it appended. */
  appendUsageBackfill(events: UsageEvent[]): UsageEvent[]
  /** Prints with live usage. */
  usageRequestIds(): string[]
  listUsage(filters: UsageFilters): UsageEvent[]
  /** Every logged change of each print created or changed since `since`, oldest first. */
  copyStageHistory(since: number): CopyStageChange[]
  /** When the first logged copy stage change of a print still here happened; undefined while there is none. */
  copyStageLogStart(): number | undefined
  /** Live events summed per consumable, kind, and unit, leaving out estimates of past prints, which never moved stock. */
  stockTotals(): StockTotal[]
  /** Every printer's printing runs over its whole life, and since each part's last replacement on it (see core/maintenance). */
  maintenanceTotals(): MaintenanceTotals
  /** Live recorded events per consumable and unit: what uses, waste, and replacements took since `since`, and when the first was logged. */
  recentStockUse(since: number): RecentStockUse[]
  /** Every print with a charge, its live spend in this currency or unpriced totalled over all time (see core/spend). */
  chargedPrints(currency: PriceCalculatorCurrency): ChargedPrint[]
  /**
   * Marks the transaction's live events undone and returns how many it marked; events a plate's transaction replaced
   * count again, and the plate goes back to unrecorded.
   */
  undoUsageTransaction(transactionId: string, undoneAt: number): number
  /**
   * Undoes the transaction's live events and appends `events` in its place, in one transaction under the workspace lock;
   * appends nothing and returns false when none of its events were live.
   */
  replaceUsageTransaction(transactionId: string, events: UsageEvent[], undoneAt: number): boolean
  /** Every printing use of the prints, undone events included, so a plate can tell which of them it replaced. */
  printingUsage(requestIds: string[]): UsageEvent[]
  listPlates(): Plate[]
  /**
   * The prints on the `limit` latest recorded plates whose recording may hold the print's own figures (measured per
   * object, or nothing else on the plate), with the plate's run time and the model's geometry and material, which
   * calibrating estimates reads. Bounded, so it stays cheap on every request list however many plates the workspace
   * has run.
   */
  recordedPlateItems(limit: number): RecordedPlateItem[]
  /** The live material each of these plate transactions used, summed per print and material. */
  plateMaterialUse(transactionIds: string[]): PlateMaterialUse[]
  /**
   * Numbers the plate after the workspace's last one. A running plate moves its copies with `moves` and puts its prints
   * on its printer in the same transaction.
   */
  createPlate(plate: NewPlate, moves?: CopyMove[]): Plate
  /** Moves a running plate's copies and sets the stage it runs in, none once the run is over. */
  movePlate(id: string, moves: CopyMove[], stage: PlateRunStage | undefined, at: number): void
  /**
   * Stores a print's skips as `skips` and, given `returned`, sends the plate's skipped copies back with its moves and
   * takes them off its items (an item left with none goes), in one transaction under the workspace lock. Does nothing
   * and returns false when the print's stored skips are no longer `expected`, or the plate has left the stage the moves
   * start from, so the same skips never move copies twice nor a copy another plate holds.
   */
  updatePrintSkips(
    jobId: string,
    expected: PrintSkips | undefined,
    skips: PrintSkips,
    returned?: { plateId: string; moves: CopyMove[] },
  ): boolean
  /** Ends every running plate, returning how many there were. */
  endPlateRuns(at: number): number
  /** The newest prints first, at most `MAX_PRINT_JOBS`. */
  listPrintJobs(): PrintJob[]
  /** Adds a print, dropping the oldest beyond `MAX_PRINT_JOBS`. */
  insertPrintJob(job: PrintJob): void
  /** Writes only the fields given, so a concurrent change to the others survives; an undefined one clears its column. */
  updatePrintJob(id: string, changes: PrintJobChanges): void
  /** Undoes the plate's usage, if any, then deletes it; false when there is no such plate. */
  deletePlate(id: string, undoneAt: number): boolean
  /**
   * Replaces the plate's recorded usage in one transaction: undoes what it recorded before, then lets `record` read the
   * prints' printing usage as it stands and append new events, marking the events it replaces undone by it. Undefined
   * when there is no such plate or `when` does not hold for it as it stands under the lock. With `printJobId`, that
   * print stores the new recording in the same transaction, so it never holds one the plate has replaced.
   */
  recordPlate(
    id: string,
    at: number,
    record: (
      plate: Plate,
      printing: UsageEvent[],
    ) => { recording: PlateRecording; items: PlateItem[]; events: UsageEvent[]; superseded: string[] },
    when?: (plate: Plate) => boolean,
    printJobId?: string,
  ): Plate | undefined
  setRequestCharge(id: string, charged: PrintCharge | null): void
  countUsers(): number
  /** Undefined clears the preference so the browser's languages decide. */
  setUserLocale(userId: string, locale: Locale | undefined): void
  /** Undefined when the user follows the browser or the stored value is no longer a supported language. */
  userLocale(userId: string): Locale | undefined
  countOwnedWorkspaces(userId: string): number
  getUserOnboarding(userId: string, workspaceId?: string): OnboardingProgress
  saveUserOnboarding(userId: string, progress: OnboardingProgress, workspaceId?: string): void
  /** Binds a phone to the account and session signed in on it, taking it over from any other account. */
  registerPushDevice(device: { token: string; userId: string; sessionId: string }, now: number): void
  /** Only the account a phone is bound to can remove it. */
  unregisterPushDevice(userId: string, token: string): void
  pushTokens(userId: string): string[]
  /** Forgets phones Expo says no longer exist, whichever account they belong to. */
  forgetPushTokens(tokens: string[]): void
  /** Undefined when the user is not a member of the workspace. */
  notificationPreferences(userId: string): NotificationPreferences | undefined
  setNotificationPreference(userId: string, kind: NotificationKind, enabled: boolean): void
  databaseInfo(): {
    location: { kind: 'local'; path: string; sizeBytes: number } | { kind: 'remote'; display: string }
    integrity: string
    lastCheckedAt: number
  }
  maintain(): { integrity: string; checkedAt: number }
  backup(destination: string): Promise<{ totalPages: number }>
  /** Journals an operation at `at`, or now. */
  beginOperation(id: string, payload: OperationPayload, at?: number): void
  /**
   * Takes a journaled operation for one run: true when its row still changed last at `updatedAt`, which it moves on,
   * so a second run that read the same row gets false.
   */
  claimOperation(id: string, updatedAt: number, now: number): boolean
  beginUploadOperation(id: string, payload: UploadOperation | AttachOperation): void
  markOperationAssetsMoved(id: string): void
  completeMoveOperation(
    id: string,
    input: { id: string; from: string; to: string; count: number; filePath: string; order?: number; movedAt?: number },
  ): void
  completeDeleteOperation(id: string, requestId: string): void
  completeUploadOperation(id: string, payload: UploadOperation): string
  /** Also names what it took off the request that the upload never moved aside, which nothing names once it commits. */
  completeAttachOperation(id: string, payload: AttachOperation): { requestId: string; unreplaced: string[] }
  completeRepeatOperation(id: string, payload: RepeatOperation): string
  /** Puts the copied model on the request unless it has one by now; false when it had. */
  completeCopyModelOperation(id: string, payload: CopyModelOperation): boolean
  /** Every unfinished operation, oldest first; with `updatedBefore`, only those that last moved on before then. */
  listOperations(updatedBefore?: number): PendingOperation[]
  finishOperation(id: string): void
  abandonOperation(id: string): void
}

type AsyncRepositoryShape = {
  [Key in keyof RepositoryShape]: RepositoryShape[Key] extends (...args: infer Args) => infer Result
    ? (...args: Args) => Promise<Awaited<Result>>
    : RepositoryShape[Key]
}

export type Repository = Omit<AsyncRepositoryShape, 'getSetting'> & {
  getSetting<T>(key: string): Promise<T | undefined>
  /** Every item of `kind`, archived ones included, in the order they were added. */
  listInventory<Kind extends InventoryKind>(kind: Kind): Promise<InventoryItems[Kind][]>
  /**
   * Stores what `change` makes of the items of `kind` while no other change to them can interleave, so edits to
   * different items never undo each other: new items join the end, changed ones are updated in place, and none may go
   * missing, since only `deleteInventoryItem` removes one. `change` may throw a `Response` to refuse.
   */
  changeInventory<Kind extends InventoryKind>(
    kind: Kind,
    change: (items: InventoryItems[Kind][]) => InventoryItems[Kind][],
  ): Promise<{ previous: InventoryItems[Kind][]; items: InventoryItems[Kind][] }>
  /**
   * Stores what `change` makes of the stores and consumables together under the same lock as `changeInventory`, so what a
   * store sells is repriced with it. The same rules as `changeInventory` hold for each.
   */
  changeStores(
    change: (stores: Store[], consumables: Consumable[]) => { stores: Store[]; consumables: Consumable[] },
  ): Promise<{ previous: Store[]; items: Store[]; consumables: Consumable[] }>
  /** What names one item of `kind`; see `InventoryReferences`. */
  inventoryReferences(kind: InventoryKind, id: string): Promise<InventoryReferences>
  /**
   * Deletes one item once `check` accepts it under the same lock as `changeInventory`, unlinking what names it as
   * `InventoryReferences` describes, and returns it with what named it and the items left. `check` may throw a `Response`.
   */
  deleteInventoryItem<Kind extends InventoryKind>(
    kind: Kind,
    id: string,
    check: (item: InventoryItems[Kind] | undefined, references: InventoryReferences) => void,
    /** What a consumable bought from a deleted store becomes, before it loses the store. */
    leaveStore?: (consumable: Consumable, store: Store) => Consumable,
  ): Promise<{ item: InventoryItems[Kind]; references: InventoryReferences; items: InventoryItems[Kind][] }>
  /**
   * Under the workspace lock, hands `choose` the newest open requests that have a model, each with its estimate row,
   * beside the quoting presets and printers; writes the claim it picks as a new row named `claim.id` in place of the
   * request's old one, and gives up the claims it names as `abandoned`. Returns the claim and its preset, if any.
   */
  claimEstimateJob(
    choose: (
      candidates: EstimateCandidate[],
      presets: QuotingPreset[],
      printers: PrinterProfile[],
    ) => { claim?: EstimateClaim; abandoned: string[] },
    claim: { id: string; claimedAt: number; leaseExpiresAt: number },
  ): Promise<{ job?: EstimateJob; preset?: QuotingPreset; abandoned: number }>
  /** The claim named `id` with its request as it stands, so a caller can tell whether the claim still holds. */
  estimateJob(id: string): Promise<{ job: EstimateJob; current: EstimateJobState } | undefined>
  /** The estimate rows of the named requests, one at most for each. */
  estimateJobsFor(requestIds: string[]): Promise<EstimateJob[]>
  /**
   * One request as an estimate sees it, with its estimate row, in one read, so the row is weighed against the model
   * revision it was read with. Undefined when the request is gone.
   */
  requestEstimate(
    id: string,
  ): Promise<{ request: Omit<EstimateCandidate, 'requestId' | 'job'> & { archived: boolean }; job?: EstimateJob } | undefined>
  /** How many estimate rows each preset digest has, by status and failure. */
  estimateJobCounts(): Promise<EstimateJobCount[]>
  /**
   * Under the workspace lock, hands `finish` the claim named `id` with its request as it stands, and stores the outcome
   * it returns as the claim's estimate. `finish` may throw a `Response`, which writes nothing.
   */
  finishEstimateJob(
    id: string,
    finish: (job: EstimateJob | undefined, current: EstimateJobState) => EstimateOutcome,
  ): Promise<EstimateJob | undefined>
  /**
   * Asks for the slicer estimate of a guest upload that is still held, with the preset that prices public quotes; keeps
   * an estimate the upload already has. False when the upload is gone.
   */
  requestGuestEstimate(estimate: { uploadId: string; presetId: string; presetDigest: string; requestedAt: number }): Promise<boolean>
  /** The slicer estimate of a guest upload, if one was asked for. */
  guestEstimate(uploadId: string): Promise<GuestEstimate | undefined>
  /**
   * Under the workspace lock, hands `choose` the guest estimates that may still be waited on (asked for since
   * `requestedSince`) of uploads that are still held, beside the quoting presets, and records the claim it picks as
   * `claim.id` with the lease `choose` gives it. Returns the claimed estimate with its upload's file name and its preset,
   * if any.
   */
  claimGuestEstimate(
    choose: (estimates: GuestEstimate[], presets: QuotingPreset[]) => { uploadId: string; leaseExpiresAt: number } | undefined,
    claim: { id: string; claimedAt: number; requestedSince: number },
  ): Promise<{ estimate: GuestEstimate; fileName: string; preset: QuotingPreset } | undefined>
  /** The guest estimate a claim named `claimId` holds, with its upload's file name while the upload is still held. */
  guestEstimateClaim(
    claimId: string,
    now: number,
  ): Promise<{ estimate: GuestEstimate; fileName?: string; presets: QuotingPreset[] } | undefined>
  /**
   * Under the workspace lock, hands `finish` the guest estimate a claim named `claimId` holds, its upload's file name while
   * the upload is still held, and the quoting presets, and stores the outcome it returns. `finish` may throw a `Response`,
   * which writes nothing.
   */
  finishGuestEstimate(
    claimId: string,
    now: number,
    finish: (estimate: GuestEstimate | undefined, current: { fileName?: string; presets: QuotingPreset[] }) => EstimateOutcome,
  ): Promise<GuestEstimate | undefined>
}

/**
 * A claimed request as it stands, beside the workspace's quoting presets and printers, so a claim can be held against
 * what a new claim would pick. `request` is undefined once the request is archived or gone.
 */
export type EstimateJobState = {
  request?: Omit<EstimateCandidate, 'requestId' | 'job'>
  presets: QuotingPreset[]
  printers: PrinterProfile[]
}

export type EstimateOutcome =
  | { status: 'done'; seconds: number; grams: number; engineVersion: string; completedAt: number }
  | { status: 'failed'; failureCode: EstimateFailureCode; failureDetail?: string; engineVersion?: string; completedAt: number }

// Final print-file storage. Keys are '/'-separated paths from core/assetKeys;
// implementations must honor the operation journal's idempotency contract
// (ensureMoved truth table, idempotent finalizeUpload, retryable purge).
export interface AssetStore {
  initialize(): Promise<void>
  createPath(requestId: string, originalFileName: string): string
  previewPath(originalRelativePath: string): string
  finalizeUpload(stagedPath: string, relativePath: string): Promise<void>
  write(relativePath: string, bytes: Uint8Array): Promise<void>
  writeStream(relativePath: string, stream: ReadableStream, size: number): Promise<void>
  read(relativePath: string): Promise<{ stream: ReadableStream; size: number }>
  stat(relativePath: string): Promise<{ size: number } | undefined>
  remove(relativePath: string): Promise<void>
  removeEmptyDirectory(relativePath: string): Promise<boolean>
  trash(relativePath: string): Promise<string | undefined>
  purgeTrash(trashPath: string): Promise<void>
  ensureMoved(sourcePath: string, destinationPath: string): Promise<void>
  exists(relativePath: string): Promise<boolean>
  trashPath(operationId: string, relativePath: string): string
  sweepTrash(): Promise<void>
  writable(): Promise<void>
  inventory(options?: { maxEntries?: number }): Promise<StorageInventory>
  clear(options?: { initialize?: boolean }): Promise<void>
}

export type StorageInventoryEntry = { path: string; type: 'file' | 'folder'; bytes?: number }
export type StorageInventory = { files: number; folders: number; bytes: number; entries: StorageInventoryEntry[]; truncated: boolean }

export interface UploadStagingArea {
  initialize(): Promise<void>
  assertCapacity(bytes: number): Promise<void>
  uploadPart(uploadId: string): string
  adoptUpload(sourceRef: string, uploadId: string): Promise<void>
  finalizeUpload(uploadId: string, stagedPath: string, destinationPath: string, assets: AssetStore): Promise<void>
  /**
   * Writes a staged file no upload session reserved space for, such as a visitor's model, through `assets`, which meters
   * it like any other write, then removes it. A replay after the file moved finds the destination and does nothing.
   */
  publishUpload(stagedPath: string, destinationPath: string, assets: AssetStore): Promise<void>
  size(filePath: string): Promise<number>
  remove(filePath: string): Promise<void>
  writable(): Promise<void>
}

export interface UploadStore {
  remove(uploadId: string): Promise<void>
}

export type TelemetryConfig = { enabled: boolean }
export type SelfSignupConfig = { enabled: boolean }
export type NativeSocialSignInConfig = { enabled: boolean }

export type StorageConfig =
  | { adapter: 'managed' }
  | { adapter: 'local'; root: string }
  | { adapter: 'webdav'; endpoint: string; root: string; username: string; password: string }
  | { adapter: 'dropbox'; root: string; layout?: 'workspace-root-v1' }
  | { adapter: 'google-drive'; root: string; layout?: 'workspace-root-v1' }
  | { adapter: 'onedrive'; root: string; layout?: 'workspace-root-v1' }
  | { adapter: 'box'; root: string; layout?: 'workspace-root-v1' }
  | {
      adapter: 's3'
      endpoint: string
      region: string
      bucket: string
      prefix?: string
      accessKeyId: string
      secretAccessKey: string
      forcePathStyle: boolean
    }

export type StorageMigrationState = 'running' | 'failed' | 'completed' | 'cancelled'
export type StorageMigrationPhase = 'clearing' | 'copying'

export type StorageMigrationFailure = { kind: 'quota' | 'cloudflareUploadLimit' | 'webdavUploadLimit'; path: string; bytes: number }

export type StorageMigration = {
  id: string
  ownerId?: string
  purpose?: 'legacy-namespace' | 'canonical-cloud-root'
  state: StorageMigrationState
  phase?: StorageMigrationPhase
  clearDestination?: boolean
  source: StorageConfig
  destination: StorageConfig
  totalFiles: number
  totalBytes: number
  copiedFiles: number
  copiedBytes: number
  currentPath?: string
  cancelRequestedAt?: number
  error?: string
  /** Set for an expected failure the browser words in the viewer's language; `error` keeps the English for logs and older clients. */
  failure?: StorageMigrationFailure
  startedAt: number
  updatedAt: number
  finishedAt?: number
}

export type PublicStorageMigration = Omit<StorageMigration, 'source' | 'destination'> & {
  source: StorageConfig
  destination: StorageConfig
}

// The stable lifecycle vocabulary. Server-side extensions (notifications,
// webhooks, printer integrations) subscribe to these; additions are fine,
// renames and removals are breaking.
export type AppEvent =
  | 'request.created'
  | 'request.updated'
  | 'request.copiesMoved'
  | 'request.copiesDeleted'
  | 'request.reordered'
  | 'request.archived'
  | 'request.unarchived'
  | 'request.deleted'
  | 'user.created'
  | 'board.changed'
  | 'storage.changed'
  | 'settings.changed'
  | 'workspace.deleted'
  | 'usage.recorded'
  | 'usage.undone'
  | 'inventory.changed'
  | 'inventory.deleted'
  | 'plate.changed'
  | 'print.received'
  | 'spoolman.received'
  | 'spoolman.restocksChanged'
  | 'orders.pendingChanged'
  | 'stores.changed'
  | 'estimate.changed'

export interface EventBus {
  publish(event: AppEvent): void
}

export type StageEmailDelivery = {
  stage: StageEmail
  request: { id: string; name: string; trackingToken: string; quantity: number }
  /** How many copies the email counts: those in Ready for the ready email, else how many reached the stage. */
  count: number
  recipient: StageEmailRecipient
  /** Whose language a contact's email is written in: the member who made the change, as invites use the inviter's. */
  actorId?: string
}

export interface Notifier {
  /** False when nothing is configured to deliver print-ready pushes, so callers can skip gathering recipients. */
  canSend(): Promise<boolean>
  /** Pushes a print-ready notice to the requester's phones. */
  printsReady(recipient: { id: string; email: string; name: string }, prints: { name: string; count: number }[]): Promise<void>
  /** False when no mail server can send, so callers take no stage email's turn. */
  canEmail(): Promise<boolean>
  stageEmail(email: StageEmailDelivery): Promise<void>
}

export interface Telemetry {
  capture(identity: string, event: string, properties?: Record<string, unknown>): void
  exception(error: unknown, properties?: Record<string, unknown>): void
}
