import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ClipboardPaste, ExternalLink, Info, Plus } from 'lucide-react'
import { Button, ButtonLink } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { consumablesOfKind, type Consumable } from '../../../core/consumables'
import { wearingParts } from '../../../core/maintenance'
import type { PriceCalculatorCurrency } from '../../../core/priceCalculator'
import { findPreset } from '../../../core/presets'
import { getPrinterPreset } from '../../../core/printerPresets'
import { shoppingList, type ShoppingGroup, type ShoppingItem } from '../../../core/shopping'
import { missingMaterials, missingWearParts, untrackedConsumables, type PartSuggestion } from '../../../core/stock'
import { inWorkspaceCurrency, needsNewRate, presetPage, storeCurrency, storeForProduct, type Store } from '../../../core/stores'
import type { PrinterProfile, PrintType } from '../../../core/types'
import type { StockLevel } from '../../../core/usage'
import { useI18n } from '../../i18n'
import { catalogueQuery, printerLifetimesQuery } from '../../queries'
import { formatMoney, formatNumber } from '../priceCalculator/format'
import { formatStock, LowMarker, StockMovementForm } from './ConsumableStock'
import { OrderRestockDialog } from './OrderRestockDialog'
import { PendingOrders } from './PendingOrders'
import { ReplacedButton, WearText } from './PrinterMaintenance'

// A farm with many models could otherwise push the consumables themselves off the first screen.
const SHOWN_PER_LIST = 4

/**
 * What to buy: tracked consumables that are low, gone, or due to run out, by store with each order's way to free
 * shipping, wear parts nearly worn or due on a printer, then what the fleet uses that the library lacks, from the parts
 * catalogue and missing materials. Adding one opens it to be priced.
 */
export function SupplyNeeds({
  workspaceSlug,
  consumables: library,
  levels: loadedLevels,
  dailyUse,
  stores,
  currency,
  printers,
  printTypes,
  onAddMaterial,
  onAddPart,
}: {
  workspaceSlug: string
  consumables: Consumable[]
  /** Undefined while stock loads, so nothing claims what is or isn't tracked yet. */
  levels?: StockLevel[]
  /** Per consumable ID, how much goes per day at its recent rate (see core/shopping). */
  dailyUse?: Record<string, number>
  stores: Store[]
  /** The workspace currency, which a store without its own prices in. */
  currency: PriceCalculatorCurrency
  printers: PrinterProfile[]
  /** What the workspace prints; nothing is suggested for another type. */
  printTypes: readonly PrintType[]
  onAddMaterial: (printType: PrintType) => void
  onAddPart: (suggestion: PartSuggestion) => void
}) {
  const { t, locale } = useI18n()
  const consumables = t.settings.consumables
  const copy = consumables.needs
  const levels = loadedLevels ?? []
  const orders = shoppingList({ consumables: library, levels, stores, rates: new Map(Object.entries(dailyUse ?? {})) })
  const toBuy = orders.reduce((total, order) => total + order.items.length, 0)
  const materials = missingMaterials(library, printers).filter(({ printType }) => printTypes.includes(printType))
  const catalogue = useQuery(catalogueQuery('parts')).data ?? []
  // Only a store with a website can be matched to the catalogue's product pages.
  const linked = stores.some((store) => store.url)
  const supplyPresets = useQuery({ ...catalogueQuery('supplies'), enabled: linked }).data
  const resinPresets = useQuery({ ...catalogueQuery('resins'), enabled: linked }).data
  const productPage = (consumable: Consumable) =>
    presetPage(
      consumable.kind === 'part'
        ? findPreset(catalogue, consumable.partPresetId)
        : consumable.kind === 'supply'
          ? findPreset(supplyPresets, consumable.supplyPresetId)
          : consumable.kind === 'resin'
            ? findPreset(resinPresets, consumable.resinPresetId)
            : undefined,
    )
  const parts = missingWearParts(library, printers, catalogue).filter(({ printType }) => printTypes.includes(printType))
  const lifetimes = useQuery(printerLifetimesQuery(workspaceSlug)).data?.lifetimes ?? []
  const wearing = wearingParts(lifetimes).flatMap(({ printerId, wear }) => {
    const printer = printers.find(({ id }) => id === printerId)
    const part = consumablesOfKind(library, 'part').find(({ id }) => id === wear.consumableId)
    return printer && !printer.archived && part ? [{ printer, part, wear }] : []
  })
  // A replaced part is fresh again and leaves the wearing list, so its row is held here to keep its Undo.
  const [replaced, setReplaced] = useState<Record<string, (typeof wearing)[number] & { transactionId: string }>>({})
  const rowKey = ({ printer, part }: { printer: { id: string }; part: { id: string } }) => `${printer.id}-${part.id}`
  const wearingRows = [...wearing, ...Object.values(replaced).filter((row) => !wearing.some((other) => rowKey(other) === rowKey(row)))]
  const [ordering, setOrdering] = useState(false)
  const nothing = toBuy === 0 && wearingRows.length === 0 && materials.length === 0 && parts.length === 0
  const untracked = untrackedConsumables(library, levels)

  const modelName = (printerPresetId: string) => {
    const preset = getPrinterPreset(printerPresetId)
    return preset ? `${preset.brand} ${preset.model}` : printerPresetId
  }

  return (
    <section aria-labelledby="supply-needs" className="grid gap-3 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="supply-needs" className="font-heading text-base leading-tight font-bold tracking-[0.01em] uppercase">
            {copy.title}
          </h2>
          {nothing && loadedLevels && (
            <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
              {untracked ? (
                <Info aria-hidden="true" className="size-4 shrink-0" />
              ) : (
                <Check aria-hidden="true" className="size-4 shrink-0 text-success" />
              )}
              {untracked ? copy.untracked(untracked) : copy.allSet}
            </p>
          )}
        </div>
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setOrdering(true)}>
          <ClipboardPaste /> {consumables.order.open}
        </Button>
      </div>
      {ordering && <OrderRestockDialog workspaceSlug={workspaceSlug} consumables={library} onClose={() => setOrdering(false)} />}
      {!nothing && <p className="-mt-1.5 text-sm text-muted-foreground">{copy.description}</p>}
      <PendingOrders workspaceSlug={workspaceSlug} consumables={library} />
      {toBuy > 0 && (
        <div className="grid min-w-0 gap-3">
          <h3 className="text-sm font-semibold">
            {copy.toBuy} <span className="font-mono text-xs font-normal text-muted-foreground">{toBuy}</span>
          </h3>
          {orders.map((order) => (
            <StoreOrder
              key={order.store?.id ?? ''}
              workspaceSlug={workspaceSlug}
              order={order}
              // With no stores set up, what to buy is one list rather than a group named for no store.
              named={orders.length > 1 || Boolean(order.store)}
              currency={currency}
              productPage={productPage}
            />
          ))}
        </div>
      )}
      {wearingRows.length > 0 && (
        <NeedList title={copy.wearingOut} count={wearingRows.length}>
          {wearingRows.map((row) => {
            const { printer, part, wear } = row
            const key = rowKey(row)
            return (
              <NeedRow
                key={key}
                name={part.name}
                detail={
                  <>
                    {copy.wornOn(printer.name)} · <WearText wear={wear} />
                  </>
                }
                action={
                  <ReplacedButton
                    printerId={printer.id}
                    part={part}
                    replacement={replaced[key]?.transactionId}
                    onReplacementChange={(transactionId) =>
                      setReplaced((current) => {
                        const { [key]: replacedRow, ...rest } = current
                        return transactionId ? { ...rest, [key]: { ...(replacedRow ?? row), transactionId } } : rest
                      })
                    }
                  />
                }
              />
            )
          })}
        </NeedList>
      )}
      {materials.length + parts.length > 0 && (
        <NeedList title={copy.missing} count={materials.length + parts.length}>
          {materials.map(({ printType, printers: count }) => (
            <NeedRow
              key={printType}
              name={copy.material[printType]}
              detail={copy.materialHint[printType](count)}
              action={<AddButton label={copy.addLabel(copy.material[printType])} onClick={() => onAddMaterial(printType)} />}
            />
          ))}
          {parts.map((suggestion) => {
            const { preset, printerPresetId, printType, printers: count } = suggestion
            const owner = printerPresetId
              ? copy.partFits(modelName(printerPresetId), count)
              : copy.partGeneric(copy.printTypes[printType], count)
            const lasts = copy.lasts(`${formatNumber(preset.lifespan, locale)} ${consumables.parts.units[preset.lifespanUnit]}`)
            return (
              <NeedRow
                key={`${printerPresetId ?? printType}-${preset.id}`}
                name={preset.name}
                detail={`${owner} · ${lasts}`}
                action={<AddButton label={copy.addLabel(preset.name)} onClick={() => onAddPart(suggestion)} />}
              />
            )
          })}
        </NeedList>
      )}
    </section>
  )
}

/**
 * One store's order: what to buy there, the order's total and shipping in the store's currency, how close it is to
 * shipping free, and what else from the store would get it there.
 */
function StoreOrder({
  workspaceSlug,
  order,
  named,
  currency,
  productPage,
}: {
  workspaceSlug: string
  order: ShoppingGroup
  named: boolean
  currency: PriceCalculatorCurrency
  /** The catalogue page a consumable's product is sold on, if the catalogue knows one. */
  productPage: (consumable: Consumable) => string | undefined
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.consumables.needs
  const { store, subtotal, shipping, toFreeShipping, topUp = [] } = order
  const own = storeCurrency(store, currency)
  const money = (value: number) => formatMoney(value, own, locale)
  const threshold = store?.freeShippingOver
  const totals = [
    copy.subtotal(money(subtotal)),
    own !== currency &&
      (store && needsNewRate(store, currency)
        ? copy.needsRate
        : copy.converted(formatMoney(inWorkspaceCurrency(subtotal, store, currency), currency, locale))),
    shipping === 0 ? copy.shipsFree : shipping !== undefined && copy.shipping(money(shipping)),
    toFreeShipping !== undefined && copy.toFreeShipping(money(toFreeShipping)),
  ].filter(Boolean)
  const name = store?.name ?? copy.noStore
  const topUpCost = topUp.reduce((total, item) => total + item.cost, 0)
  const link = (consumable: Consumable) => {
    const page = store && productPage(consumable)
    return page && storeForProduct([store], page) ? page : undefined
  }
  const row = (item: ShoppingItem) => (
    <ShoppingRow key={item.consumable.id} workspaceSlug={workspaceSlug} item={item} money={money} page={link(item.consumable)} />
  )
  return (
    <section aria-label={name} className="grid min-w-0 gap-1.5">
      {named && (
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h4 className="text-sm font-medium [overflow-wrap:anywhere]">
            {store?.url ? (
              <a
                href={store.url}
                target="_blank"
                rel="noreferrer"
                aria-label={copy.openStore(name)}
                className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
              >
                {name} <ExternalLink aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
              </a>
            ) : (
              name
            )}
          </h4>
          <p className="font-mono text-xs text-muted-foreground">{totals.join(' · ')}</p>
        </div>
      )}
      {threshold !== undefined && store && (
        <Progress
          value={Math.min(100, (subtotal / threshold) * 100)}
          completeTone="success"
          aria-label={copy.freeShippingProgress(store.name)}
        />
      )}
      <NeedList>{order.items.map(row)}</NeedList>
      {topUp.length > 0 && toFreeShipping !== undefined && (
        <div className="grid min-w-0 gap-1 rounded-md bg-muted/40 px-3 py-2">
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <h5 className="text-xs font-semibold">{copy.topUp}</h5>
            <p className="font-mono text-xs text-muted-foreground">
              {topUpCost >= toFreeShipping ? copy.reachesFree : copy.stillShort(money(toFreeShipping - topUpCost))}
            </p>
          </div>
          <NeedList>{topUp.map(row)}</NeedList>
        </div>
      )}
    </section>
  )
}

/** One thing to buy: how much is left and for how long, how much to buy at what cost, and a way to restock it. */
function ShoppingRow({
  workspaceSlug,
  item: { consumable, level, daysLeft, packs, pack, cost },
  money,
  page,
}: {
  workspaceSlug: string
  item: ShoppingItem
  money: (value: number) => string
  /** Its product page on the store's site. */
  page?: string
}) {
  const { t, locale } = useI18n()
  const copy = t.settings.consumables.needs
  const stock = t.settings.consumables.stock
  return (
    <NeedRow
      name={consumable.name}
      detail={
        <>
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            {level.missing ? (
              <span className="font-medium text-destructive">{stock.none}</span>
            ) : (
              <>
                {level.low && <LowMarker />}
                <span>{stock.left(formatStock(level.onHand, consumable, locale, stock))}</span>
                {/* Under a day says nothing the amount left does not already. */}
                {daysLeft !== undefined && Math.round(daysLeft) > 0 && (
                  <span>· {copy.daysLeft(Math.round(daysLeft), formatNumber(Math.round(daysLeft), locale))}</span>
                )}
                {level.minimum !== undefined && <span>· {stock.warnsBelow(formatStock(level.minimum, consumable, locale, stock))}</span>}
              </>
            )}
          </span>
          <span className="block">
            {copy.buy(
              pack === 1
                ? formatStock(packs, consumable, locale, stock)
                : `${formatNumber(packs, locale)} × ${formatStock(pack, consumable, locale, stock)}`,
              money(cost),
            )}
          </span>
        </>
      }
      action={
        <span className="flex shrink-0 items-center gap-1">
          {page && (
            <ButtonLink
              variant="ghost"
              size="icon-sm"
              aria-label={copy.openProduct(consumable.name)}
              href={page}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink />
            </ButtonLink>
          )}
          {/* A filament Spoolman manages is restocked by adding its spool in Spoolman. */}
          {level.spoolman ? (
            <span className="text-xs text-muted-foreground">{stock.spoolman.managed}</span>
          ) : (
            <RestockPopover workspaceSlug={workspaceSlug} consumable={consumable} onHand={level.onHand} />
          )}
        </span>
      }
    />
  )
}

function NeedList({ title, count, children }: { title?: string; count?: number; children: ReactNode[] }) {
  const more = useI18n().t.settings.consumables.needs
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? children : children.slice(0, SHOWN_PER_LIST)
  return (
    <div className="grid min-w-0 gap-1">
      {title && (
        <h3 className="text-sm font-semibold">
          {title} <span className="font-mono text-xs font-normal text-muted-foreground">{count}</span>
        </h3>
      )}
      <ul className="grid min-w-0 divide-y">{shown}</ul>
      {children.length > SHOWN_PER_LIST && (
        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setExpanded((current) => !current)}>
          {expanded ? more.showFewer : more.showAll(children.length)}
        </Button>
      )}
    </div>
  )
}

function NeedRow({ name, detail, action }: { name: string; detail: ReactNode; action: ReactNode }) {
  return (
    <li className="flex min-w-0 items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{name}</p>
        <div className="text-xs text-muted-foreground">{detail}</div>
      </div>
      {action}
    </li>
  )
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  const copy = useI18n().t.settings.consumables.needs
  return (
    <Button type="button" variant="outline" size="sm" aria-label={label} onClick={onClick}>
      <Plus /> {copy.add}
    </Button>
  )
}

function RestockPopover({ workspaceSlug, consumable, onHand }: { workspaceSlug: string; consumable: Consumable; onHand: number }) {
  const copy = useI18n().t.settings.consumables
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="sm" aria-label={copy.needs.restockLabel(consumable.name)}>
            {copy.stock.actions.restock}
          </Button>
        }
      />
      <PopoverContent align="end" className="w-80 p-0">
        <StockMovementForm
          className="border-0 bg-transparent"
          workspaceSlug={workspaceSlug}
          consumable={consumable}
          kind="restock"
          onHand={onHand}
          onDone={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  )
}
