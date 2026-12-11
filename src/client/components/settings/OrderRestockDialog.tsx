import { useId, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { consumablesOfKind, type Consumable, type FilamentColour } from '../../../core/consumables'
import { filamentConsumableName, type FilamentPreset } from '../../../core/filamentPresets'
import {
  ORDER_VENDOR_BRANDS,
  matchOrderLine,
  orderRestock,
  type OrderLineMatch,
  type OrderRestockChoice,
} from '../../../core/orders/orderRestock'
import { parseOrderEmail, type OrderLine, type ParsedOrder } from '../../../core/orders/orderEmail'
import type { PendingOrder } from '../../../core/orders/pendingOrders'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS, type PriceCalculatorCurrency } from '../../../core/priceCalculator'
import { resinPresetName, type ResinPreset } from '../../../core/resinPresets'
import { MAX_RESTOCK_SPOOLS } from '../../../core/spoolmanRestocks'
import { storeCurrency } from '../../../core/stores'
import { confirmPendingOrder, restockFromOrder, undoUsage } from '../../../server/fns'
import { createId } from '../../id'
import { useI18n } from '../../i18n'
import { catalogueQuery, priceCalculatorSettingsQuery, stockQuery, storesQuery } from '../../queries'
import { invalidateQueries } from '../../queryState'
import { ColourSwatch } from '../ColourSwatch'
import { DialogShell } from '../DialogShell'
import { formatMoney } from '../priceCalculator/format'
import { formatQuantity } from './ConsumableStock'

const SKIP = 'skip'
const ADD = 'add'
const SPOOLMAN = 'spoolman'

type Row = { key: string; line: OrderLine; match: OrderLineMatch }

/**
 * Restocks from a pasted order confirmation, or from an order that arrived by email and waits to be confirmed. A
 * pasted email is read here and dropped once read, so it never leaves the browser; each line an order lists is matched
 * to the library for someone to confirm or change before anything is stored.
 */
export function OrderRestockDialog({
  workspaceSlug,
  consumables,
  pending,
  onClose,
}: {
  workspaceSlug: string
  consumables: Consumable[]
  /** An order already read, which confirming restocks and removes; there is nothing to paste. */
  pending?: PendingOrder
  onClose: () => void
}) {
  const copy = useI18n().t.settings.consumables.order
  const [order, setOrder] = useState<ParsedOrder | undefined>(pending)
  return order ? (
    <OrderReview
      workspaceSlug={workspaceSlug}
      consumables={consumables}
      order={order}
      pendingId={pending?.id}
      onBack={pending ? undefined : () => setOrder(undefined)}
      onClose={onClose}
    />
  ) : (
    <DialogShell onClose={onClose} title={copy.title} description={copy.description}>
      <OrderPaste onRead={setOrder} />
    </DialogShell>
  )
}

function OrderPaste({ onRead }: { onRead: (order: ParsedOrder) => void }) {
  const { t, locale } = useI18n()
  const copy = t.settings.consumables.order
  const id = useId()
  const [pasted, setPasted] = useState('')
  const [missing, setMissing] = useState(false)
  const shops = new Intl.ListFormat(locale, { type: 'disjunction' }).format(Object.values(ORDER_VENDOR_BRANDS))
  const read = (text: string) => {
    const order = parseOrderEmail(text)
    if (order) onRead(order)
    else setMissing(text.trim() !== '')
  }
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={id}>{copy.pasteLabel}</FieldLabel>
      <Textarea
        id={id}
        className="max-h-[45dvh] min-h-40 font-mono text-xs"
        spellCheck={false}
        aria-invalid={missing || undefined}
        value={pasted}
        onChange={(event) => {
          setPasted(event.target.value)
          setMissing(false)
        }}
        onPaste={(event) => {
          const html = event.clipboardData.getData('text/html')
          const text = html || event.clipboardData.getData('text/plain')
          if (!parseOrderEmail(text)) return
          event.preventDefault()
          read(text)
        }}
      />
      <FieldDescription>
        {copy.pasteHint} {copy.shops(shops)}
      </FieldDescription>
      {missing && <FieldError>{copy.notFound(shops)}</FieldError>}
      <Button type="button" className="mt-1 justify-self-end" disabled={!pasted.trim()} onClick={() => read(pasted)}>
        {copy.read}
      </Button>
    </Field>
  )
}

function OrderReview({
  workspaceSlug,
  consumables,
  order,
  pendingId,
  onBack,
  onClose,
}: {
  workspaceSlug: string
  consumables: Consumable[]
  order: ParsedOrder
  pendingId?: string
  onBack?: () => void
  onClose: () => void
}) {
  const copy = useI18n().t.settings.consumables.order
  const queryClient = useQueryClient()
  const currency =
    useQuery(priceCalculatorSettingsQuery(workspaceSlug)).data?.settings.currency ?? DEFAULT_PRICE_CALCULATOR_SETTINGS.currency
  const levels = useQuery(stockQuery(workspaceSlug)).data?.stock
  const stores = useQuery(storesQuery(workspaceSlug)).data?.stores ?? []
  const catalogue = useQuery(catalogueQuery('filaments')).data
  const resins = useQuery(catalogueQuery('resins')).data
  const managed = useMemo(() => new Set(levels?.flatMap((level) => (level.spoolman ? [level.consumableId] : []))), [levels])
  const rows = useMemo<Row[] | undefined>(
    () =>
      catalogue &&
      resins &&
      levels &&
      order.lines.map((line, index) => ({
        key: `line-${index}`,
        line,
        match: matchOrderLine(order.vendor, line, consumables, catalogue, managed, resins),
      })),
    [catalogue, resins, levels, order, consumables, managed],
  )
  const priced = order.currency === currency
  const [targets, setTargets] = useState<Record<string, string>>({})
  const [updatePrices, setUpdatePrices] = useState(false)
  const target = (row: Row) => targets[row.key] ?? defaultTarget(row, priced)
  const choices = (rows ?? []).flatMap((row): OrderRestockChoice[] => {
    const chosen = target(row)
    if (chosen === SKIP) return []
    if (row.match.kind === 'spoolman') return [{ line: row.line, spoolman: row.match.consumableId }]
    if (chosen === ADD) return row.match.kind === 'catalogue' ? [{ line: row.line, add: row.match }] : []
    return [{ line: row.line, consumableId: chosen }]
  })
  const input =
    catalogue && orderRestock(order, choices, { consumables, stores, catalogue, resins, currency, updatePrices, newId: createId })
  // A consumable from a store in the order's currency takes its price even when the workspace's differs.
  const takesPrices =
    priced ||
    choices.some((choice) => {
      const consumable = 'consumableId' in choice && consumables.find(({ id }) => id === choice.consumableId)
      return (
        consumable &&
        order.currency ===
          storeCurrency(
            stores.find(({ id }) => id === consumable.storeId),
            currency,
          )
      )
    })
  const callRestock = useServerFn(restockFromOrder)
  const callConfirm = useServerFn(confirmPendingOrder)
  const callUndo = useServerFn(undoUsage)
  const restock = useMutation({
    mutationFn: () =>
      pendingId
        ? callConfirm({ data: { workspaceSlug, id: pendingId, restock: input! } })
        : callRestock({ data: { workspaceSlug, ...input! } }),
    onSuccess: async ({ transactionId, spoolmanSpools }) => {
      await invalidateQueries(queryClient, 'stock', 'usage', 'consumables', 'spoolman', 'pending-orders')
      const count = input!.restocks.length
      const notes = [
        count > 0 && spoolmanSpools > 0 && copy.spoolmanQueued(spoolmanSpools),
        (input!.added.length > 0 || input!.prices.length > 0) && copy.undoKeeps,
      ].filter(Boolean)
      toast(count > 0 ? copy.done(count) : copy.spoolmanQueued(spoolmanSpools), {
        ...(notes.length > 0 && { description: notes.join(' ') }),
        ...(transactionId && {
          action: {
            label: copy.undo,
            onClick: () =>
              void callUndo({ data: { workspaceSlug, transactionId } }).then(() => invalidateQueries(queryClient, 'stock', 'usage')),
          },
        }),
      })
      onClose()
    },
  })
  const count = (input?.restocks.length ?? 0) + (input?.spoolman?.length ?? 0)
  return (
    <DialogShell
      onClose={onClose}
      title={copy.title}
      description={copy.summary(ORDER_VENDOR_BRANDS[order.vendor], order.lines.length)}
      className="sm:max-w-[640px]"
      footer={
        <>
          {onBack && (
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={onBack}>
              {copy.pasteAnother}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>
            {copy.cancel}
          </Button>
          <Button type="button" disabled={!count || restock.isPending} onClick={() => restock.mutate()}>
            {restock.isPending && <Spinner />} {copy.submit(count)}
          </Button>
        </>
      }
    >
      {!rows || !catalogue || !resins ? (
        <Spinner />
      ) : (
        <>
          {/* Order lines can carry an address line the parser mistook for a product, so replays never record them. */}
          <ul className="ph-no-capture grid divide-y rounded-md border" data-order-lines>
            {rows.map((row) => (
              <OrderLineRow
                key={row.key}
                row={row}
                catalogue={catalogue}
                resins={resins}
                consumables={consumables}
                currency={order.currency}
                priced={priced}
                value={target(row)}
                onChange={(value) => setTargets((current) => ({ ...current, [row.key]: value }))}
              />
            ))}
          </ul>
          {takesPrices ? (
            <label className="flex items-start gap-2.5 text-sm" htmlFor="order-update-prices">
              <Checkbox id="order-update-prices" className="mt-0.5" checked={updatePrices} onCheckedChange={setUpdatePrices} />
              <span className="grid gap-0.5">
                {copy.updatePrices}
                <span className="text-xs text-muted-foreground">{copy.updatePricesHint}</span>
              </span>
            </label>
          ) : (
            order.currency && <p className="text-xs text-muted-foreground">{copy.otherCurrency(order.currency)}</p>
          )}
          {restock.error != null && <FieldError>{copy.error}</FieldError>}
        </>
      )}
    </DialogShell>
  )
}

/** A matched line restocks its match; a catalogue colour joins the list when the order prices it; anything else waits for a pick. */
function defaultTarget({ line, match }: Row, priced: boolean) {
  if (match.kind === 'library') return match.consumableId
  if (match.kind === 'spoolman') return SPOOLMAN
  if (match.kind === 'catalogue' && priced && line.linePrice !== undefined) return ADD
  return SKIP
}

function OrderLineRow({
  row,
  catalogue,
  resins,
  consumables,
  currency,
  priced,
  value,
  onChange,
}: {
  row: Row
  catalogue: readonly FilamentPreset[]
  resins: readonly ResinPreset[]
  consumables: Consumable[]
  currency?: PriceCalculatorCurrency
  priced: boolean
  value: string
  onChange: (value: string) => void
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.consumables.order
  const id = useId()
  const { line, match } = row
  const library = consumablesOfKind(consumables, line.kind === 'resin' ? 'resin' : 'filament')
  const swatch = (item?: Consumable) => (item?.kind === 'filament' ? item.colour?.hex : undefined)
  const addable = match.kind === 'catalogue' && priced && line.linePrice !== undefined
  const addName = match.kind === 'catalogue' ? catalogueName(catalogue, resins, match.presetId, match.colour) : undefined
  const managed = match.kind === 'spoolman' ? library.find((item) => item.id === match.consumableId) : undefined
  const options = [
    ...(addable && addName ? [{ value: ADD, label: copy.add(addName), hex: match.colour?.hex }] : []),
    ...(match.kind === 'spoolman'
      ? [{ value: SPOOLMAN, label: copy.spoolmanAdd(Math.min(line.quantity, MAX_RESTOCK_SPOOLS)), hex: swatch(managed) }]
      : library.map((item) => ({ value: item.id, label: item.name, hex: swatch(item) }))),
    { value: SKIP, label: copy.skip, hex: undefined },
  ]
  const chosen = options.find((option) => option.value === value)
  const hex = chosen?.hex ?? (match.kind === 'catalogue' ? match.colour?.hex : undefined)
  const title = [line.product, line.colour?.name].filter(Boolean).join(' · ')
  const details = [
    line.form && copy.form[line.form],
    line.millilitres
      ? `${line.quantity} × ${formatQuantity(line.millilitres, 'ml', locale)}`
      : line.grams
        ? `${line.quantity} × ${formatQuantity(line.grams, 'g', locale)}`
        : `× ${line.quantity}`,
    line.linePrice !== undefined && currency && formatMoney(line.linePrice, currency, locale),
  ].filter(Boolean)
  return (
    <li className="grid min-w-0 gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center sm:gap-4">
      <div className="flex min-w-0 items-start gap-2">
        {hex && <ColourSwatch hex={hex} className="mt-1" />}
        <div className="min-w-0">
          <p className="text-sm font-medium [overflow-wrap:anywhere]">
            {title}
            {line.colour?.code && <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{line.colour.code}</span>}
          </p>
          <p className="font-mono text-xs text-muted-foreground">{details.join(' · ')}</p>
        </div>
      </div>
      <Field className="min-w-0 gap-1">
        <FieldLabel htmlFor={id} className="sr-only">
          {copy.target(title)}
        </FieldLabel>
        <Select items={options} value={value} onValueChange={(next) => next && onChange(next)}>
          <SelectTrigger className="w-full min-w-0" id={id}>
            <SelectValue>
              {chosen?.hex && <ColourSwatch hex={chosen.hex} />}
              <span className="truncate">{value === ADD ? copy.addShort : chosen?.label}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.hex && <ColourSwatch hex={option.hex} className="self-center" />}
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {value === SKIP && match.kind === 'unmatched' && <FieldDescription className="text-xs">{copy.unmatched}</FieldDescription>}
        {value === SKIP && match.kind === 'catalogue' && !addable && (
          <FieldDescription className="text-xs">{copy.needsPrice}</FieldDescription>
        )}
        {match.kind === 'spoolman' && (
          <FieldDescription className="text-xs">
            {copy.spoolman}{' '}
            <Link to="/settings/$section" params={{ section: 'spoolman' }} className="underline underline-offset-2">
              {copy.spoolmanLink}
            </Link>
          </FieldDescription>
        )}
      </Field>
    </li>
  )
}

function catalogueName(catalogue: readonly FilamentPreset[], resins: readonly ResinPreset[], presetId: string, colour?: FilamentColour) {
  if (!colour) {
    const resin = resins.find(({ id }) => id === presetId)
    return resin && resinPresetName(resin)
  }
  const preset = catalogue.find(({ id }) => id === presetId)
  return preset ? filamentConsumableName(preset, colour) : colour.name
}
