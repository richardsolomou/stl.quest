import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Input } from '@/components/ui/input'
import {
  CALIBRATED_PRINTER_MIN_PRINTS,
  CALIBRATED_WASTE_MIN_PRINTS,
  PINNED_GRAMS_PER_HOUR_LIMITS,
  pinnedRateEntry,
  type CalibrationReport,
  type ErrorSpread,
  type PrinterCalibration,
} from '../../../core/estimateCalibration'
import type { PrinterProfile, PrintType } from '../../../core/types'
import { useI18n } from '../../i18n'
import { useWorkspaceSlug } from '../../workspace'
import { useInventory } from '../../inventory'
import { estimateCalibrationQuery, printersQuery } from '../../queries'
import { useAutosave } from '../../useAutosave'
import { formatNumber } from '../priceCalculator/format'
import { SettingsSection } from './SettingsLayout'

/** Each filament printer's print-time rate, where it came from, a pin for it, and how close calibrated estimates land. */
export function CalibrationSection({ workspaceSlug }: { workspaceSlug: string }) {
  const { t } = useI18n()
  const copy = t.calculator.calibration
  const report = useQuery(estimateCalibrationQuery(workspaceSlug)).data
  const profiles = useQuery(printersQuery(workspaceSlug)).data?.profiles ?? []
  if (!report || report.printers.length === 0) return null
  return (
    <SettingsSection title={copy.title} description={copy.description(CALIBRATED_PRINTER_MIN_PRINTS)}>
      <div className="grid gap-1">
        <div className="flex items-end justify-between gap-3 text-sm text-muted-foreground">
          <span>{copy.printer}</span>
          <span className="w-28 shrink-0">{copy.pin}</span>
        </div>
        <ul className="divide-y border-y">
          {report.printers.map((printer) => {
            const profile = profiles.find(({ id }) => id === printer.id)
            return profile && <PrinterRate key={printer.id} printer={printer} profile={profile} />
          })}
        </ul>
        <p className="text-sm text-muted-foreground">{copy.pinHint}</p>
      </div>
      <FittedWaste report={report} />
      <Accuracy error={report.error} />
    </SettingsSection>
  )
}

function PrinterRate({ printer, profile }: { printer: PrinterCalibration; profile: PrinterProfile }) {
  const { t, locale } = useI18n()
  const copy = t.calculator.calibration
  const { save } = useInventory('printers')
  const queryClient = useQueryClient()
  const workspaceSlug = useWorkspaceSlug()
  const [draft, setDraft] = useState(profile.pinnedGramsPerHour === undefined ? '' : String(profile.pinnedGramsPerHour))
  // A number field reports '' for an entry it cannot read; its validity says whether that was really empty. It is read on
  // every input event, because React skips onChange while the value stays '', as when an unreadable entry is deleted.
  const [unreadable, setUnreadable] = useState(false)
  const { pin, valid } = pinnedRateEntry(draft, unreadable)
  useAutosave({
    value: pin,
    initial: profile.pinnedGramsPerHour,
    valid,
    save: async (pinnedGramsPerHour) => {
      await save({ ...profile, pinnedGramsPerHour })
      // The printer list takes the saved item at once; the rates it feeds are read again rather than left to realtime.
      await queryClient.invalidateQueries({ queryKey: estimateCalibrationQuery(workspaceSlug).queryKey })
    },
  })
  const rate = (gramsPerHour = 0) => formatNumber(gramsPerHour, locale, 0)
  const { measured } = printer
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="truncate font-medium">{printer.name}</p>
        <p className="text-sm text-muted-foreground">
          {printer.source === 'pinned'
            ? copy.pinned(rate(printer.gramsPerHour))
            : printer.source === 'calibrated'
              ? copy.calibrated(rate(printer.gramsPerHour), printer.prints)
              : copy.uncalibrated(printer.prints, CALIBRATED_PRINTER_MIN_PRINTS)}
          {printer.source === 'pinned' &&
            ` · ${measured.source === 'calibrated' ? copy.measured(rate(measured.gramsPerHour), measured.prints) : copy.uncalibrated(measured.prints, CALIBRATED_PRINTER_MIN_PRINTS)}`}
        </p>
        {!valid && (
          <p className="text-sm text-destructive" role="alert">
            {copy.pinRange(PINNED_GRAMS_PER_HOUR_LIMITS.min, PINNED_GRAMS_PER_HOUR_LIMITS.max)}
          </p>
        )}
      </div>
      <Input
        className="w-28 shrink-0"
        type="number"
        inputMode="decimal"
        min={PINNED_GRAMS_PER_HOUR_LIMITS.min}
        max={PINNED_GRAMS_PER_HOUR_LIMITS.max}
        placeholder={copy.pinPlaceholder}
        aria-label={copy.pinFor(printer.name)}
        aria-invalid={!valid || undefined}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onInput={(event) => setUnreadable(event.currentTarget.validity.badInput)}
      />
    </li>
  )
}

function FittedWaste({ report }: { report: CalibrationReport }) {
  const { t, locale } = useI18n()
  const copy = t.calculator.calibration
  const fitted = Object.entries(report.supportsAndWastePercent).flatMap(([printType, fit]) =>
    fit ? [{ printType: printType as PrintType, ...fit }] : [],
  )
  return (
    <p className="text-sm text-muted-foreground">
      {fitted.length === 0
        ? copy.wasteDefault(CALIBRATED_WASTE_MIN_PRINTS)
        : fitted
            .map(({ printType, percent, prints }) =>
              copy.wasteFitted(t.calculator.job[printType], formatNumber(percent, locale, 0), prints),
            )
            .join(' ')}
    </p>
  )
}

function Accuracy({ error }: { error: CalibrationReport['error'] }) {
  const { t, locale } = useI18n()
  const copy = t.calculator.calibration
  if (error.calibrated.prints === 0) return <p className="text-sm text-muted-foreground">{copy.accuracyEmpty}</p>
  const spread = (value?: ErrorSpread) =>
    value ? copy.spread(formatNumber(value.median * 100, locale, 0), formatNumber(value.p90 * 100, locale, 0)) : '–'
  const rows = [
    { label: copy.calibratedRow, value: error.calibrated },
    { label: copy.defaultRow, value: error.uncalibrated },
  ]
  return (
    <div className="grid gap-2">
      <p className="text-sm font-medium">{copy.accuracy(error.calibrated.prints)}</p>
      <table className="w-full text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th scope="col" className="py-1 pr-4 font-normal">
              <span className="sr-only">{copy.estimate}</span>
            </th>
            <th scope="col" className="py-1 pr-4 font-normal">
              {copy.time}
            </th>
            <th scope="col" className="py-1 font-normal">
              {copy.material}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, value }) => (
            <tr key={label} className="border-t">
              <th scope="row" className="py-1 pr-4 text-left font-normal">
                {label}
              </th>
              <td className="py-1 pr-4 font-mono tabular-nums">{spread(value.minutes)}</td>
              <td className="py-1 font-mono tabular-nums">{spread(value.material)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{copy.spreadHint}</p>
    </div>
  )
}
