import { useQuery } from '@tanstack/react-query'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { consumablesOfKind, type Consumable } from '../../core/consumables'
import type { PrintType, PublicPrintRequest } from '../../core/types'
import { printTypeLabel } from '../fleet'
import { useI18n } from '../i18n'
import { requestMaterialOptions } from '../requestEditor'
import { consumablesQuery } from '../queries'
import { useWorkspaceSlug } from '../workspace'
import { ColourSwatch } from './ColourSwatch'
import { DetailRow } from './DetailRow'

const DEFAULT = 'default'

/** The colour a material shows in: a filament's own, none for resin. */
export function materialHex(material?: Consumable) {
  return material?.kind === 'filament' ? material.colour?.hex : undefined
}

/** Admin-only: the library is private to admins. */
function useLibrary() {
  return useQuery(consumablesQuery(useWorkspaceSlug())).data?.consumables ?? []
}

/** Picks the request's resin or filament, or leaves it on the first active one of its print type. */
export function RequestMaterialField({
  printType,
  value,
  onChange,
}: {
  printType: PrintType
  /** Empty for the default material. */
  value: string
  onChange: (materialId: string) => void
}) {
  const { t } = useI18n()
  const options = requestMaterialOptions(useLibrary(), printType, value).map((option) => ({
    value: option.id ?? DEFAULT,
    label: option.id
      ? option.material.name
      : option.material
        ? t.requests.material.defaultChoice(option.material.name)
        : t.requests.material.defaultUnnamed,
    hex: materialHex(option.material),
  }))
  if (!options.length) return null
  const selected = value || DEFAULT
  const chosen = options.find((option) => option.value === selected)
  return (
    <Field className="sm:col-span-2">
      <FieldLabel htmlFor="request-material">{printTypeLabel(t, printType)}</FieldLabel>
      <Select items={options} value={selected} onValueChange={(next) => onChange(next && next !== DEFAULT ? next : '')}>
        <SelectTrigger id="request-material" className="w-full">
          <SelectValue>
            {chosen?.hex && <ColourSwatch hex={chosen.hex} />}
            <span className="truncate">{chosen?.label}</span>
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
    </Field>
  )
}

/** The material a request is made in, as the request modal reads it. */
export function RequestMaterialDetail({ request }: { request: PublicPrintRequest }) {
  const { t } = useI18n()
  const library = useLibrary()
  if (!request.printType) return null
  const chosen = request.material ? library.find(({ id }) => id === request.material?.id) : undefined
  const fallback = consumablesOfKind(library, request.printType)[0]
  const shown = chosen ?? fallback
  if (!shown) return null
  const hex = materialHex(shown)
  return (
    <DetailRow label={printTypeLabel(t, request.printType)}>
      <span className="flex min-w-0 items-center gap-1.5">
        {hex && <ColourSwatch hex={hex} />}
        <span className="min-w-0 break-words">{chosen ? chosen.name : t.requests.material.defaultChoice(shown.name)}</span>
      </span>
      {chosen?.archived && <p className="mt-0.5 text-xs text-muted-foreground">{t.requests.material.archived}</p>}
    </DetailRow>
  )
}
