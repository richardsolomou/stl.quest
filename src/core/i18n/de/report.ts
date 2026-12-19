import type { report as en } from '../en/report'

export const report: typeof en = {
  title: 'Bericht',
  description:
    'Wie die Werkstatt in einem Zeitraum lief: was hereinkam, was fertig wurde, wie lange Drucke warteten, wie die Drucker liefen und was die Arbeit wert war.',
  loading: 'Bericht wird geladen…',
  loadError: 'Bericht konnte nicht geladen werden',
  period: {
    legend: 'Zeitraum',
    '7-days': 'Letzte 7 Tage',
    '30-days': 'Letzte 30 Tage',
    '3-months': 'Letzte 3 Monate',
    custom: 'Eigener',
    from: 'Von',
    to: 'Bis',
    limit: (days) => `Bis zu ${days} Tage`,
  },
  previous: (value) => `${value} im Zeitraum davor`,
  exportCsv: 'Als CSV exportieren',
  more: (count) => `${count} weitere`,
  none: '—',
  unavailable: 'Für diesen Zeitraum nicht erfasst',
  throughput: {
    title: 'Durchsatz',
    requests: 'Eingegangene Anfragen',
    copies: 'Fertige Exemplare',
    perDay: 'Exemplare pro Tag',
  },
  leadTime: {
    title: 'Durchlaufzeit',
    description:
      'Nur für Drucke gezählt, deren jeden Stufenwechsel STL Quest aufgezeichnet hat; vor Ihrem Update verschobene Drucke bleiben außen vor.',
    measure: 'Messgröße',
    median: 'Median',
    p90: '90. Perzentil',
    count: 'Gezählt',
    firstReady: 'Von der Anfrage bis zum ersten fertigen Exemplar',
    allReady: 'Von der Anfrage bis zu allen fertigen Exemplaren',
    stage: (stage) => `Zeit in ${stage}`,
    empty: 'In diesem Zeitraum hat seit Beginn der Aufzeichnung kein Druck eine Stufe abgeschlossen.',
  },
  printers: {
    title: 'Drucker',
    description: 'Aus dem Verbrauchsprotokoll: bei jedem Schritt oder jeder Platte erfasste Druckerzeit und fehlgeschlagene Drucke.',
    printer: 'Drucker',
    hours: 'Stunden',
    runs: 'Drucke',
    failedRuns: 'Fehlgeschlagen',
    failureRate: 'Fehlerquote',
    utilisation: 'Auslastung',
    empty: 'Noch keine Drucker.',
    trackingOff: 'Die Verbrauchserfassung ist aus, daher wird keine Druckerzeit erfasst.',
  },
  value: {
    title: 'Wert',
    finished: 'Fertige Arbeit',
    finishedNote: (quoted, estimated) => `${quoted} berechnet, ${estimated} geschätzt`,
    cost: 'Druckkosten',
    costNote: 'Im Zeitraum verbrauchtes Material und Druckerzeit',
    difference: 'Differenz',
    otherCurrency: (amount, currency) => `Außerdem ${amount} in ${currency} berechnet, nicht umgerechnet.`,
    unpriced: (count) =>
      count === 1
        ? '1 fertiges Exemplar hat weder Berechnung noch Schätzung und zählt daher nicht.'
        : `${count} fertige Exemplare haben weder Berechnung noch Schätzung und zählen daher nicht.`,
  },
  sources: {
    title: 'Anfragen nach Herkunft',
    source: 'Herkunft',
    requests: 'Anfragen',
    board: 'Board',
  },
  csv: {
    hours: 'Stunden',
  },
}
