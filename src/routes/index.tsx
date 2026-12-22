import { useEffect, useRef, useState } from 'react'
import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useMutation } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { CircleAlert, Plus } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { canAttachModel } from '../core/request'
import { AccountMenu } from '../client/components/AccountMenu'
import { AppShell } from '../client/components/AppShell'
import { AppStrip } from '../client/components/AppStrip'
import { Board } from '../client/components/Board'
import { RequestModal } from '../client/components/RequestModal'
import { UploadForm } from '../client/components/UploadForm'
import { AuthScreen } from '../client/components/AuthScreen'
import { landingHead, landingPage } from '../client/landing/discovery'
import { HomePage } from '../client/landing/HomePage'
import { showsLanding } from '../client/landing/site'
import { BoardFilters } from '../client/components/BoardFilters'
import { BoardPresence } from '../client/components/BoardPresence'
import { Brand } from '../client/components/Brand'
import { OnboardingProgress } from '../client/components/OnboardingProgress'
import { ManageTagsDialog } from '../client/components/ManageTagsDialog'
import { MyRequests } from '../client/components/MyRequests'
import { filtersFromSearch, updateRequestSearch, validateRequestSearch } from '../client/boardSearch'
import { QueryState } from '../client/components/QueryState'
import { retryQueries } from '../client/queryState'
import { requestViewedProperties } from '../client/telemetry'
import { PrintersPane } from '../client/components/settings/PrintersPane'
import { StoragePane } from '../client/components/settings/StoragePane'
import { peopleQuery, pendingEstimateRefetchInterval, requestsQuery, sessionQuery } from '../client/queries'
import { useWorkspaceSlug } from '../client/workspace'
import { storageSetupState } from '../client/onboarding'
import type { PublicPrintRequest } from '../core/types'
import { printGroupBranchIds } from '../core/printGroups'
import { createPrintGroup, deletePrintGroup, updatePrintGroup } from '../server/fns'
import { errorMessage } from '../core/error'
import { droppedFileRole } from '../client/coverImage'
import { useI18n } from '../client/i18n'
export const Route = createFileRoute('/')({
  validateSearch: validateRequestSearch,
  beforeLoad: async ({ context, search }) => {
    const landing = showsLanding(await context.queryClient.ensureQueryData(sessionQuery()))
    // Sign-up links predate the landing page, which now owns the hosted front door.
    if (landing && search.signup) throw redirect({ to: '/sign-in', search: { signup: true } })
    return { landing }
  },
  head: ({ match }) => (match.context.landing ? landingHead(landingPage('/')) : {}),
  component: Home,
})

const EMPTY_REQUESTS: PublicPrintRequest[] = []

function Home() {
  const queryClient = useQueryClient()
  const search = Route.useSearch()
  const { data: session } = useSuspenseQuery(sessionQuery())
  const [reopenedStorage, setReopenedStorage] = useState(false)
  const { t } = useI18n()
  if (showsLanding(session)) return <HomePage />
  if (!session.identity) {
    return <AuthScreen setupRequired={session.setupRequired} hosted={session.hosted} auth={session.auth} creatingAccount={search.signup} />
  }
  if (session.identity.role === 'admin') {
    const showStorage = reopenedStorage || !session.storageConfigured
    const showPrinters = !showStorage && !session.printersConfigured
    if (showStorage || showPrinters) {
      const leaveStorage = () => setReopenedStorage(false)
      return (
        <main className="h-dvh overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[680px] flex-col p-4 sm:p-6">
            <Card>
              <CardHeader className="gap-4">
                <div className="flex items-start justify-between gap-3">
                  <Brand />
                  <AccountMenu side="bottom" align="end" />
                </div>
                {session.workspace && (
                  <p className="text-sm text-muted-foreground">
                    {t.board.page.settingUp.before}
                    <span className="font-medium text-foreground">{session.workspace.name}</span>
                    {t.board.page.settingUp.after}
                  </p>
                )}
                <OnboardingProgress step={showStorage ? 1 : 2} />
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {showStorage ? (
                  <StoragePane
                    onboarding
                    onSaved={() => {
                      leaveStorage()
                      void queryClient.invalidateQueries({ queryKey: ['session'] })
                    }}
                    onKeepCurrent={leaveStorage}
                  />
                ) : (
                  <PrintersPane
                    onboarding
                    onSaved={() => void queryClient.invalidateQueries({ queryKey: ['session'] })}
                    onBack={() => setReopenedStorage(true)}
                  />
                )}
              </CardContent>
            </Card>
          </div>
        </main>
      )
    }
  }
  return <AuthenticatedHome />
}

function AuthenticatedHome() {
  const queryClient = useQueryClient()
  const workspaceSlug = useWorkspaceSlug()
  const { t } = useI18n()
  const page = t.board.page
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const {
    data: {
      identity,
      workflow,
      ownRequestsOnly,
      printers,
      printersConfigured,
      printTypes,
      storageConfigured,
      storageReady,
      hosted,
      nativeApp,
    },
  } = useSuspenseQuery(sessionQuery(workspaceSlug))
  const isAdmin = identity?.role === 'admin'
  const isWorkspaceOwner = identity?.workspaceRole === 'owner'
  const hideRequester = ownRequestsOnly
  const effectiveSearch = !isWorkspaceOwner && search.sort === 'round-robin' ? { ...search, sort: undefined } : search
  const filters = filtersFromSearch(effectiveSearch)
  const requestsResult = useQuery({ ...requestsQuery(workspaceSlug, filters), refetchInterval: pendingEstimateRefetchInterval })
  const peopleResult = useQuery(peopleQuery(workspaceSlug))
  const result = requestsResult.data
  const people = peopleResult.data
  const requests = result?.requests ?? EMPTY_REQUESTS
  const tags = result?.groups ?? []
  const selectedTagIds = search.tag ? printGroupBranchIds(tags, search.tag) : undefined
  const visibleRequests = selectedTagIds ? requests.filter((request) => request.groups.some((tag) => selectedTagIds.has(tag.id))) : requests
  // A workspace that prints one type would stamp it on every card, so cards name the type only when there is a choice.
  const showPrintTypes = printTypes.length > 1
  const facets = result?.facets ?? { requesters: [], total: 0, available: 0 }
  const posthog = usePostHog()
  const [uploadOpen, setUploadOpen] = useState(false)
  const [addMode, setAddMode] = useState<'upload' | 'link'>('upload')
  const [droppedFiles, setDroppedFiles] = useState<File[]>([])
  // The MIME type of the first file being dragged over the page, so the drop overlay can say what the drop will do.
  const [draggedType, setDraggedType] = useState<string>()
  const [openRequestId, setOpenRequestId] = useState<string | null>(null)
  const [manageTags, setManageTags] = useState(false)
  const [tagError, setTagError] = useState<string>()
  const refreshRequests = () => queryClient.invalidateQueries({ queryKey: ['requests', workspaceSlug] })
  const updateTagMutation = useMutation({ mutationFn: useServerFn(updatePrintGroup), onSuccess: refreshRequests })
  const deleteTagMutation = useMutation({ mutationFn: useServerFn(deletePrintGroup), onSuccess: refreshRequests })
  const createTagMutation = useMutation({ mutationFn: useServerFn(createPrintGroup), onSuccess: refreshRequests })
  const [droppedFile, setDroppedFile] = useState<File>()
  const uploadOpenRef = useRef(uploadOpen)
  uploadOpenRef.current = uploadOpen

  useEffect(() => {
    if (!storageReady) {
      setDraggedType(undefined)
      return
    }
    let depth = 0
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false
    const onDragEnter = (event: DragEvent) => {
      if (hasFiles(event)) {
        depth++
        if (!uploadOpenRef.current) setDraggedType(event.dataTransfer?.items[0]?.type ?? '')
      }
    }
    const onDragOver = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault()
    }
    const onDragLeave = (event: DragEvent) => {
      if (hasFiles(event)) {
        depth = Math.max(0, depth - 1)
        if (!depth) setDraggedType(undefined)
      }
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth = 0
      setDraggedType(undefined)
      if (uploadOpenRef.current) return
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return
      // An open print takes the drop itself, so a tweaked file lands on that card instead of adding a second one.
      if (modelDropTargetRef.current) {
        setDroppedFile(files[0])
        return
      }
      posthog.capture('upload_opened', { source: 'drop', file_count: files.length })
      setDroppedFiles(files)
      setAddMode('upload')
      setUploadOpen(true)
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [posthog, storageReady])

  // A print opened from My requests may sit outside the current board filters; that list shares this cache entry,
  // which stays enabled while such a print is open so workspace invalidations keep the dialog current.
  const openOffBoard = openRequestId !== null && !requests.some((request) => request.id === openRequestId)
  const myRequestsResult = useQuery({
    ...requestsQuery(workspaceSlug, { requester: identity?.id }),
    enabled: openOffBoard,
    refetchInterval: pendingEstimateRefetchInterval,
  })
  const findRequest = (id: string | null) =>
    requests.find((request) => request.id === id) ?? myRequestsResult.data?.requests.find((request) => request.id === id)
  const openRequest = (id: string) => {
    setOpenRequestId(id)
    posthog.capture('request_viewed', requestViewedProperties(findRequest(id), isAdmin))
  }
  const selectedRequest = findRequest(openRequestId)
  const modelDropTarget = selectedRequest !== undefined && canAttachModel(selectedRequest, storageReady)
  const dropRole = modelDropTarget && draggedType !== undefined ? droppedFileRole(selectedRequest, draggedType) : undefined
  const modelDropTargetRef = useRef(modelDropTarget)
  modelDropTargetRef.current = modelDropTarget
  if (!identity) return null
  const me = identity
  return (
    <AppShell active="board" fill>
      {((isAdmin && (!storageConfigured || !printersConfigured)) || !storageReady) && (
        <WorkspaceSetupNotice
          isAdmin={isAdmin}
          storageConfigured={storageConfigured}
          storageReady={storageReady}
          printersConfigured={printersConfigured}
        />
      )}
      {hosted && !nativeApp && <AppStrip />}
      {result ? (
        <>
          <BoardFilters
            className="pb-3"
            search={effectiveSearch}
            facets={facets}
            tags={tags}
            onManageTags={isAdmin ? () => setManageTags(true) : undefined}
            prioritySortLabel={isAdmin ? undefined : t.board.sort.myPriority}
            showRoundRobin={isWorkspaceOwner}
            presence={
              <span className="contents max-sm:hidden">
                <BoardPresence workspaceSlug={workspaceSlug} visible={!hideRequester} />
              </span>
            }
            action={
              <>
                <MyRequests workspaceSlug={workspaceSlug} userId={me.id} workflow={workflow} onOpenRequest={openRequest} />
                <Button
                  type="button"
                  data-onboarding="upload"
                  onClick={() => {
                    posthog.capture('add_print_opened', { source: 'button' })
                    setAddMode('upload')
                    setUploadOpen(true)
                  }}
                >
                  <Plus />
                  <span className="max-sm:sr-only">{page.addPrint}</span>
                </Button>
              </>
            }
            onChange={(patch, replace = false) => void navigate({ to: '/', search: updateRequestSearch(effectiveSearch, patch), replace })}
          />
          <Board
            requests={visibleRequests}
            groups={result.groups}
            workflow={workflow}
            isAdmin={isAdmin}
            showRequesters={!hideRequester}
            showPrintTypes={showPrintTypes}
            uploadsEnabled={storageReady}
            selectedTagIds={selectedTagIds}
            filtered={search.tag !== undefined || Object.entries(filters).some(([key, value]) => key !== 'sort' && value !== undefined)}
            sort={effectiveSearch.sort ?? 'fair'}
            printers={printers}
            onOpenRequest={openRequest}
            onAddPrint={() => {
              posthog.capture('add_print_opened', { source: 'empty_queue' })
              setAddMode('upload')
              setUploadOpen(true)
            }}
          />
          {manageTags && (
            <ManageTagsDialog
              tags={tags}
              pending={updateTagMutation.isPending || deleteTagMutation.isPending || createTagMutation.isPending}
              error={tagError}
              onCreate={async (name, parentId) => {
                setTagError(undefined)
                try {
                  return await createTagMutation.mutateAsync({
                    data: { workspaceSlug, name, parentId, status: workflow.statuses[0].id, items: [] },
                  })
                } catch (error) {
                  setTagError(errorMessage(error, page.tagCreateFailed))
                }
              }}
              onSave={async (id, fields) => {
                setTagError(undefined)
                try {
                  await updateTagMutation.mutateAsync({ data: { workspaceSlug, id, ...fields } })
                  return true
                } catch (error) {
                  setTagError(errorMessage(error, page.tagUpdateFailed))
                  return false
                }
              }}
              onDelete={async (tag) => {
                setTagError(undefined)
                try {
                  await deleteTagMutation.mutateAsync({ data: { workspaceSlug, id: tag.id } })
                } catch (error) {
                  setTagError(errorMessage(error, page.tagDeleteFailed))
                }
              }}
              onCancel={() => {
                if (!updateTagMutation.isPending && !deleteTagMutation.isPending && !createTagMutation.isPending) {
                  setManageTags(false)
                  setTagError(undefined)
                }
              }}
            />
          )}
        </>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center p-6">
          <QueryState
            loading={requestsResult.isPending}
            error={requestsResult.error}
            loadingLabel={page.loading}
            errorTitle={page.loadError}
            onRetry={() => void retryQueries(requestsResult.refetch)}
            className="w-full max-w-xl"
          />
        </div>
      )}
      {draggedType !== undefined && !uploadOpen && (!modelDropTarget || dropRole) && (
        <div
          className={cn(
            'pointer-events-none fixed inset-3 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-background/85 font-heading text-lg tracking-wide uppercase text-primary',
            // Above the open print dialog, which is where the drop will land.
            modelDropTarget ? 'z-60' : 'z-9',
          )}
        >
          {!modelDropTarget
            ? page.dropToAdd
            : dropRole === 'cover'
              ? page.dropToCover
              : selectedRequest.hasFile
                ? page.dropToReplace
                : page.dropToAttach}
        </div>
      )}
      {uploadOpen && (
        <UploadForm
          initialFiles={droppedFiles}
          initialMode={addMode}
          uploadsEnabled={storageReady}
          isAdmin={isAdmin}
          onClose={() => {
            setUploadOpen(false)
            setDroppedFiles([])
          }}
        />
      )}
      {selectedRequest && people && (
        <RequestModal
          request={selectedRequest}
          people={people}
          hideRequester={hideRequester}
          isAdmin={isAdmin}
          printers={printers}
          uploadsEnabled={storageReady}
          droppedFile={droppedFile}
          onDroppedFileHandled={() => setDroppedFile(undefined)}
          onClose={() => setOpenRequestId(null)}
        />
      )}
    </AppShell>
  )
}

function WorkspaceSetupNotice({
  isAdmin,
  storageConfigured,
  storageReady,
  printersConfigured,
}: {
  isAdmin: boolean
  storageConfigured: boolean
  storageReady: boolean
  printersConfigured: boolean
}) {
  const { t } = useI18n()
  const n = t.board.setupNotice
  if (!isAdmin) {
    return (
      <Alert className="m-3 mb-0">
        <CircleAlert />
        <AlertTitle>{n.uploadsUnavailableTitle}</AlertTitle>
        <AlertDescription>{n.uploadsUnavailableBody}</AlertDescription>
      </Alert>
    )
  }

  if (storageSetupState(storageConfigured, storageReady) === 'unavailable') {
    return (
      <Alert className="m-3 mb-0" variant="destructive">
        <CircleAlert />
        <AlertTitle>{n.storageUnavailableTitle}</AlertTitle>
        <AlertDescription>
          {n.storageUnavailableBody}{' '}
          <Link to="/settings/$section" params={{ section: 'storage' }}>
            {n.reviewStorage}
          </Link>
          .
        </AlertDescription>
      </Alert>
    )
  }

  return (
    <Alert className="m-3 mb-0">
      <CircleAlert />
      <AlertTitle>{n.finishTitle}</AlertTitle>
      <AlertDescription>
        {n.finishBody}{' '}
        {(!storageConfigured || !storageReady) && (
          <>
            <Link to="/settings/$section" params={{ section: 'storage' }}>
              {storageReady ? n.reviewStorage : n.configureStorage}
            </Link>
            {!storageReady && n.toEnableUploads}
            {!printersConfigured && n.or}
          </>
        )}
        {!printersConfigured && (
          <Link to="/settings/$section" params={{ section: 'printers' }}>
            {n.addPrinters}
          </Link>
        )}
        .
      </AlertDescription>
    </Alert>
  )
}
