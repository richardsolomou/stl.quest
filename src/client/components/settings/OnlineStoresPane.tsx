import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { ExternalLink, Plus, Store } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from '@/components/ui/combobox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type { Consumable, FilamentConsumable, ResinConsumable } from '../../../core/consumables'
import {
  STORE_PROVIDERS,
  storeShop,
  type StoreModelView,
  type StoreProductLink,
  type StoreProductView,
  type StoreProvider,
} from '../../../core/storeOrders'
import { connectStore, disconnectStore, linkStoreProduct } from '../../../server/fns'
import { useI18n } from '../../i18n'
import type { Messages } from '../../../core/i18n'
import { consumablesQuery, storeConnectionsQuery, type StoreConnectionsView } from '../../queries'
import { invalidateQueries } from '../../queryState'
import { REPOSITORY_URL } from '../../sourceCode'
import { useAutosave } from '../../useAutosave'
import { useWorkspaceSlug } from '../../workspace'
import { ColourSwatch } from '../ColourSwatch'
import { ConfirmDialog } from '../ConfirmDialog'
import { DialogProblem } from '../DialogProblem'
import { AutosaveStatus } from '../AutosaveStatus'
import { DialogShell } from '../DialogShell'
import { QueryState } from '../QueryState'
import { SettingRow } from '../SettingRow'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'

const DOCS_URL = `${REPOSITORY_URL}/blob/main/docs/stores.md`
// Base UI reserves an empty value for no selection, so the default material needs its own value.
const DEFAULT_MATERIAL = 'default'

type Material = FilamentConsumable | ResinConsumable
type Connection = StoreConnectionsView['connections'][number]

function printMaterials(consumables: Consumable[]) {
  return consumables.filter((item): item is Material => !item.archived && (item.kind === 'filament' || item.kind === 'resin'))
}

/** The stores whose paid orders arrive here, and what each product those orders named prints as. */
/**
 * What the material select reads for a chosen material it cannot show: one no longer in use once the materials load,
 * else that they are loading, or that they did not load.
 */
export function chosenMaterialFallback(
  copy: Pick<Messages['settings']['onlineStores']['productDialog'], 'materialUnavailable' | 'materialsLoading' | 'materialNotLoaded'>,
  materials: Material[] | undefined,
  failed: boolean,
) {
  if (materials) return copy.materialUnavailable
  return failed ? copy.materialNotLoaded : copy.materialsLoading
}

export function OnlineStoresPane() {
  const workspaceSlug = useWorkspaceSlug()
  const copy = useI18n().t.settings.onlineStores
  const query = useQuery(storeConnectionsQuery(workspaceSlug))
  const [connecting, setConnecting] = useState(false)
  const header = (
    <PageHeader
      title={copy.title}
      description={copy.description}
      actions={
        query.data && (
          <Button size="sm" onClick={() => setConnecting(true)}>
            <Plus /> {copy.connect}
          </Button>
        )
      }
    />
  )
  if (!query.data) {
    return (
      <SettingsPage>
        {header}
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      </SettingsPage>
    )
  }
  return (
    <SettingsPage>
      {header}
      <Connections workspaceSlug={workspaceSlug} connections={query.data.connections} />
      {query.data.connections.length > 0 && (
        <Products
          workspaceSlug={workspaceSlug}
          connections={query.data.connections}
          products={query.data.products}
          models={query.data.models}
        />
      )}
      {connecting && <ConnectDialog workspaceSlug={workspaceSlug} onDone={() => setConnecting(false)} />}
    </SettingsPage>
  )
}

function Connections({ workspaceSlug, connections }: { workspaceSlug: string; connections: Connection[] }) {
  const { t, locale } = useI18n()
  const copy = t.settings.onlineStores.connections
  const [confirming, setConfirming] = useState<Connection>()
  const queryClient = useQueryClient()
  const disconnect = useMutation({
    mutationFn: useServerFn(disconnectStore),
    onSuccess: async () => {
      setConfirming(undefined)
      await invalidateQueries(queryClient, 'store-connections')
    },
  })
  const when = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  return (
    <SettingsSection title={copy.title} description={copy.description}>
      <div className="grid gap-4">
        {connections.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy.empty}</p>
        ) : (
          connections.map((connection) => (
            <SettingRow
              key={connection.id}
              icon={<Store />}
              name={connection.shop}
              status={connection.receivedAt ? { label: copy.receiving, tone: 'on' } : { label: copy.waiting, tone: 'ready' }}
              detail={connection.receivedAt ? copy.received(when.format(connection.receivedAt)) : copy.none}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disconnect.isPending}
                  onClick={() => {
                    disconnect.reset()
                    setConfirming(connection)
                  }}
                >
                  {copy.disconnect}
                </Button>
              }
            />
          ))
        )}
        <a href={DOCS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm underline underline-offset-2">
          {t.settings.onlineStores.docs}
          <ExternalLink className="size-3.5" />
        </a>
      </div>
      <ConfirmDialog
        open={confirming !== undefined}
        title={copy.disconnectConfirm.title(confirming?.shop ?? '')}
        description={copy.disconnectConfirm.description}
        confirmLabel={copy.disconnectConfirm.confirm}
        destructive
        pending={disconnect.isPending}
        problem={disconnect.error ? { title: copy.error, hint: copy.errorHint, error: disconnect.error.message } : undefined}
        onConfirm={() => confirming && disconnect.mutate({ data: { workspaceSlug, connectionId: confirming.id } })}
        onCancel={() => {
          setConfirming(undefined)
          disconnect.reset()
        }}
      />
    </SettingsSection>
  )
}

function ConnectDialog({ workspaceSlug, onDone }: { workspaceSlug: string; onDone: () => void }) {
  const { t } = useI18n()
  const copy = t.settings.onlineStores
  const queryClient = useQueryClient()
  const [provider, setProvider] = useState<StoreProvider>('shopify')
  const [shop, setShop] = useState('')
  const [shopTouched, setShopTouched] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const woo = copy.dialog.woocommerce
  const connect = useMutation({
    mutationFn: useServerFn(connectStore),
    onSuccess: async () => {
      await invalidateQueries(queryClient, 'store-connections')
      onDone()
    },
  })
  const shopInvalid = Boolean(shop.trim()) && !storeShop(provider, shop)
  const ready = !shopInvalid && shop.trim() && clientId.trim() && clientSecret.trim()
  const shopify = provider === 'shopify'
  return (
    <DialogShell open title={copy.dialog.title} className="sm:max-w-[560px]" onClose={onDone}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || connect.isPending) return
          connect.mutate({
            data: shopify
              ? { workspaceSlug, provider, shop, clientId, clientSecret, ...(accessToken.trim() && { accessToken }) }
              : { workspaceSlug, provider, shop, consumerKey: clientId, consumerSecret: clientSecret },
          })
        }}
      >
        <SegmentedControl
          legend={copy.dialog.provider}
          className="w-full sm:w-72"
          value={provider}
          options={STORE_PROVIDERS.map((value) => ({ value, label: copy.dialog.providers[value] }))}
          onChange={(next) => {
            // The fields name different things on each platform, so nothing typed for one is sent to the other.
            setProvider(next)
            setShop('')
            setShopTouched(false)
            setClientId('')
            setClientSecret('')
            setAccessToken('')
            connect.reset()
          }}
        />
        <p className="text-sm text-muted-foreground">
          {shopify ? copy.dialog.intro : woo.intro}{' '}
          <a href={DOCS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
            {copy.docs}
            <ExternalLink className="size-3.5" />
          </a>
        </p>
        <Field>
          <FieldLabel htmlFor="store-shop">{shopify ? copy.dialog.shop : woo.site}</FieldLabel>
          <Input
            id="store-shop"
            value={shop}
            autoComplete="off"
            placeholder={shopify ? 'my-shop.myshopify.com' : 'https://shop.example.com'}
            aria-invalid={shopTouched && shopInvalid}
            onChange={(event) => setShop(event.target.value)}
            onBlur={() => setShopTouched(true)}
          />
          <FieldDescription>{shopify ? copy.dialog.shopHint : woo.siteHint}</FieldDescription>
          {shopTouched && shopInvalid && <FieldError>{shopify ? copy.dialog.shopInvalid : woo.siteInvalid}</FieldError>}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="store-client-id">{shopify ? copy.dialog.clientId : woo.consumerKey}</FieldLabel>
            <Input id="store-client-id" value={clientId} autoComplete="off" onChange={(event) => setClientId(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="store-client-secret">{shopify ? copy.dialog.clientSecret : woo.consumerSecret}</FieldLabel>
            <Input
              id="store-client-secret"
              type="password"
              value={clientSecret}
              autoComplete="off"
              onChange={(event) => setClientSecret(event.target.value)}
            />
            <FieldDescription>{shopify ? copy.dialog.clientSecretHint : woo.consumerSecretHint}</FieldDescription>
          </Field>
        </div>
        {shopify && (
          <Field>
            <FieldLabel htmlFor="store-access-token">{copy.dialog.accessToken}</FieldLabel>
            <Input
              id="store-access-token"
              type="password"
              value={accessToken}
              autoComplete="off"
              onChange={(event) => setAccessToken(event.target.value)}
            />
            <FieldDescription>{copy.dialog.accessTokenHint}</FieldDescription>
          </Field>
        )}
        <DialogProblem
          title={copy.dialog.notConnected}
          hint={shopify ? copy.dialog.notConnectedHint : woo.notConnectedHint}
          error={connect.error?.message}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onDone}>
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={!ready || connect.isPending}>
            {connect.isPending && <Spinner />}
            {copy.dialog.submit}
          </Button>
        </div>
      </form>
    </DialogShell>
  )
}

function Products({
  workspaceSlug,
  connections,
  products,
  models,
}: {
  workspaceSlug: string
  connections: Connection[]
  products: StoreProductView[]
  models: StoreModelView[]
}) {
  const t = useI18n().t.settings.onlineStores
  const copy = t.products
  const consumablesState = useQuery(consumablesQuery(workspaceSlug))
  const consumables = consumablesState.data?.consumables
  const materials = consumables && printMaterials(consumables)
  const [editing, setEditing] = useState<StoreProductView>()
  const shops = new Map(connections.map((connection) => [connection.id, connection.shop]))
  const summary = (link?: StoreProductLink) => {
    if (!link) return copy.notLinked
    if (!link.printed) return copy.notPrinted
    const model = models.find(({ id }) => id === link.modelRequestId)
    const material = materials?.find(({ id }) => id === link.consumableId)
    const materialName = link.consumableId ? (material?.name ?? (materials && t.productDialog.materialUnavailable)) : copy.defaultMaterial
    return [model?.fileName ?? copy.noModel, materialName].filter(Boolean).join(' · ')
  }
  return (
    <SettingsSection title={copy.title} description={copy.description} layout="stacked">
      {products.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      ) : (
        <ul className="grid divide-y">
          {products.map((product) => (
            <li
              key={`${product.connectionId}:${product.productId}`}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-[1_1_16rem]">
                <p className="font-semibold [overflow-wrap:anywhere]">{product.title}</p>
                <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                  {[connections.length > 1 && shops.get(product.connectionId), copy.orders(product.orders), summary(product.link)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={copy.chooseLabel(product.title)}
                onClick={() => setEditing(product)}
              >
                {copy.choose}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <ProductDialog
          workspaceSlug={workspaceSlug}
          product={editing}
          models={models}
          materials={materials}
          materialsError={consumablesState.error ?? undefined}
          onRetryMaterials={() => void consumablesState.refetch()}
          onDone={() => setEditing(undefined)}
        />
      )}
    </SettingsSection>
  )
}

function ProductDialog({
  workspaceSlug,
  product,
  models,
  materials,
  materialsError,
  onRetryMaterials,
  onDone,
}: {
  workspaceSlug: string
  product: StoreProductView
  models: StoreModelView[]
  /** Undefined until the materials load. */
  materials?: Material[]
  materialsError?: Error
  onRetryMaterials: () => void
  onDone: () => void
}) {
  const { t } = useI18n()
  const copy = t.settings.onlineStores.productDialog
  const anchor = useComboboxAnchor()
  const queryClient = useQueryClient()
  // A product that is not printed keeps its model and material, so turning printing back on restores them.
  const [draft, setDraft] = useState<StoreProductLink>(() => product.link ?? { productId: product.productId, printed: true })
  const [initial] = useState(draft)
  const link = useMutation({
    mutationFn: useServerFn(linkStoreProduct),
    onSuccess: () => invalidateQueries(queryClient, 'store-connections'),
  })
  const autosave = useAutosave({
    value: draft,
    initial,
    save: (next) => link.mutateAsync({ data: { workspaceSlug, connectionId: product.connectionId, link: next } }),
  })
  const close = async () => {
    if (await autosave.flush()) onDone()
  }
  const model = models.find(({ id }) => id === draft.modelRequestId) ?? null
  const material = materials?.find(({ id }) => id === draft.consumableId)
  const unavailable = chosenMaterialFallback(copy, materials, Boolean(materialsError))
  const materialLabel = material?.name ?? (draft.consumableId ? unavailable : copy.defaultMaterial)
  const materialOptions = [
    { value: DEFAULT_MATERIAL, label: copy.defaultMaterial, hex: undefined as string | undefined },
    ...(draft.consumableId && materials && !material
      ? [{ value: draft.consumableId, label: copy.materialUnavailable, hex: undefined }]
      : []),
    ...(materials ?? []).map((item) => ({
      value: item.id,
      label: item.name,
      hex: item.kind === 'filament' ? item.colour?.hex : undefined,
    })),
  ]
  const chooseMaterial = (id: string) =>
    setDraft((current) => {
      if (id === current.consumableId) return current
      const { consumableId: _material, ...rest } = current
      const chosen = materials?.find((item) => item.id === id)
      return chosen ? { ...rest, consumableId: chosen.id } : rest
    })
  return (
    <DialogShell
      open
      title={copy.title(product.title)}
      className="sm:max-w-[560px]"
      status={<AutosaveStatus status={autosave.status} onRetry={() => void autosave.retry()} />}
      onClose={() => void close()}
      footer={
        <Button type="button" onClick={() => void close()}>
          {t.common.done}
        </Button>
      }
    >
      <div className="grid gap-4">
        <Field orientation="horizontal">
          <Switch
            id="store-product-printed"
            checked={draft.printed}
            onCheckedChange={(printed) => setDraft((current) => ({ ...current, printed }))}
          />
          <div className="grid gap-1">
            <FieldLabel htmlFor="store-product-printed">{copy.printed}</FieldLabel>
            <FieldDescription>{copy.printedHint}</FieldDescription>
          </div>
        </Field>
        {draft.printed && (
          <>
            <Field>
              <FieldLabel htmlFor="store-product-model">{copy.model}</FieldLabel>
              <Combobox
                items={models}
                value={model}
                onValueChange={(next: StoreModelView | null) =>
                  setDraft(({ modelRequestId: _id, ...rest }) => (next ? { ...rest, modelRequestId: next.id } : rest))
                }
                itemToStringLabel={(item: StoreModelView) => `${item.name} (${item.fileName})`}
                isItemEqualToValue={(item: StoreModelView, current: StoreModelView) => item.id === current.id}
              >
                <div ref={anchor}>
                  <ComboboxInput id="store-product-model" placeholder={copy.modelSearch} showClear className="w-full min-w-0" />
                </div>
                <ComboboxContent anchor={anchor} className="min-w-0">
                  <ComboboxEmpty>{copy.noModels}</ComboboxEmpty>
                  <ComboboxList>
                    {(item: StoreModelView) => (
                      <ComboboxItem key={item.id} value={item} className="min-w-0">
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {item.name} <span className="text-muted-foreground">({item.fileName})</span>
                          {item.archived && <span className="text-muted-foreground"> · {copy.archived}</span>}
                        </span>
                      </ComboboxItem>
                    )}
                  </ComboboxList>
                </ComboboxContent>
              </Combobox>
              <FieldDescription>{copy.modelHint}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="store-product-material">{copy.material}</FieldLabel>
              <Select
                items={materialOptions}
                value={draft.consumableId ?? DEFAULT_MATERIAL}
                disabled={!materials}
                onValueChange={(next) => next && chooseMaterial(next)}
              >
                <SelectTrigger className="w-full" id="store-product-material">
                  <SelectValue>
                    {material?.kind === 'filament' && material.colour && <ColourSwatch hex={material.colour.hex} />}
                    <span className="truncate">{materialLabel}</span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {materialOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.hex && <ColourSwatch hex={option.hex} className="self-center" />}
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!materials && materialsError && (
                <FieldError>
                  {copy.materialsFailed}{' '}
                  <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onRetryMaterials}>
                    {t.common.retry}
                  </Button>
                </FieldError>
              )}
            </Field>
          </>
        )}
      </div>
    </DialogShell>
  )
}
