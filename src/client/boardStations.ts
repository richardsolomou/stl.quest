import type { PrinterProfile, PrinterSummary, PrintType } from '../core/types'

type StationEntry = { request: { printer?: Pick<PrinterSummary, 'id'> } }

export type BoardStation<Entry> = {
  printer?: PrinterProfile
  entries: Entry[]
  /** The print to offer an idle printer, and the stage it would start from. */
  next?: Entry
  nextFrom?: 'up_next' | 'todo'
}

/**
 * The printing stage as the fleet sees it: one station per active printer in fleet order, each holding the copies
 * assigned to it and the print to offer it next, then any copies no active printer owns. The offer is the first up-next
 * entry waiting for the printer (bar the lead, which up next already offers), or else the first queued print assigned to
 * it, so a shop that starts prints straight from its queue still sees what each idle printer could take. A filtered
 * board offers nothing: it may hide the print a printer is running, so an idle-looking printer could be busy.
 */
export function boardStations<Entry extends StationEntry>(
  printers: PrinterProfile[],
  printing: Entry[],
  upNext: Entry[],
  queue: Entry[] = [],
  { filtered = false }: { filtered?: boolean } = {},
): BoardStation<Entry>[] {
  const active = printers.filter((printer) => !printer.archived)
  const stations: BoardStation<Entry>[] = active.map((printer) => {
    const assigned = (entry: Entry) => entry.request.printer?.id === printer.id
    const entries = printing.filter(assigned)
    if (entries.length || filtered) return { printer, entries }
    const waiting = upNext.slice(1).find(assigned)
    if (waiting) return { printer, entries, next: waiting, nextFrom: 'up_next' }
    const queued = queue.find(assigned)
    return queued ? { printer, entries, next: queued, nextFrom: 'todo' } : { printer, entries }
  })
  const activeIds = new Set(active.map((printer) => printer.id))
  const unassigned = printing.filter((entry) => !entry.request.printer || !activeIds.has(entry.request.printer.id))
  if (unassigned.length) stations.push({ printer: undefined, entries: unassigned })
  return stations
}

/**
 * What starting a station's offer moves: the offered copies from the stage they wait in (with that stage's tags) onto the
 * station's printer. Nothing for a station with no printer or no offer.
 */
export function stationStart<Entry extends { request: { id: string; groups: { id: string; status: string }[] }; count: number }>(
  station: BoardStation<Entry>,
) {
  const { printer, next } = station
  if (!printer || !next) return undefined
  const from = station.nextFrom ?? 'up_next'
  return {
    requestId: next.request.id,
    from,
    count: next.count,
    tagIds: next.request.groups.filter((group) => group.status === from).map((group) => group.id),
    printerId: printer.id,
  }
}

/** A printer a print can start on, with the copies it is already printing. */
export type StartPrinter = { printer: PrinterProfile; printing: number; assigned: boolean }

/**
 * The printers a print can start on: every station printer of its print type (any printer when it has none), its assigned
 * printer first, then idle printers before busy ones, each in fleet order.
 */
export function startPrinters(
  stations: BoardStation<{ count: number }>[],
  request: { printType?: PrintType; printer?: Pick<PrinterSummary, 'id' | 'printType'> },
): StartPrinter[] {
  const printType = request.printType ?? request.printer?.printType
  const rank = (start: StartPrinter) => (start.assigned ? 0 : start.printing ? 2 : 1)
  return stations
    .flatMap(({ printer, entries }) =>
      printer && (!printType || printer.printType === printType)
        ? [
            {
              printer,
              printing: entries.reduce((sum, entry) => sum + entry.count, 0),
              assigned: printer.id === request.printer?.id,
            },
          ]
        : [],
    )
    .sort((left, right) => rank(left) - rank(right))
}
