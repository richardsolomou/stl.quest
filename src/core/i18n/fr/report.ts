import type { report as en } from '../en/report'

export const report: typeof en = {
  title: 'Rapport',
  description:
    'Comment l’atelier s’en est sorti sur une période : ce qui est arrivé, ce qui s’est terminé, combien de temps les impressions ont attendu, comment les imprimantes ont tourné et ce que valait le travail.',
  loading: 'Chargement du rapport…',
  loadError: 'Impossible de charger le rapport',
  period: {
    legend: 'Période',
    '7-days': '7 derniers jours',
    '30-days': '30 derniers jours',
    '3-months': '3 derniers mois',
    custom: 'Personnalisée',
    from: 'Du',
    to: 'Au',
    limit: (days) => `Jusqu’à ${days} jours`,
  },
  previous: (value) => `${value} sur la période précédente`,
  exportCsv: 'Exporter en CSV',
  more: (count) => `${count} de plus`,
  none: '—',
  unavailable: 'Non enregistré sur cette période',
  throughput: {
    title: 'Production',
    requests: 'Demandes reçues',
    copies: 'Exemplaires terminés',
    perDay: 'Exemplaires par jour',
  },
  leadTime: {
    title: 'Délais',
    description:
      'Comptés seulement pour les impressions dont STL Quest a enregistré chaque changement d’étape ; celles déplacées avant votre mise à jour sont exclues.',
    measure: 'Mesure',
    median: 'Médiane',
    p90: '90e centile',
    count: 'Comptées',
    firstReady: 'De la demande au premier exemplaire prêt',
    allReady: 'De la demande à tous les exemplaires prêts',
    stage: (stage) => `Temps en ${stage}`,
    empty: 'Aucune impression n’a terminé d’étape sur cette période depuis que les changements d’étape sont enregistrés.',
  },
  printers: {
    title: 'Imprimantes',
    description:
      'D’après le journal de consommation : le temps d’imprimante enregistré à chaque étape ou plateau, et les impressions ratées.',
    printer: 'Imprimante',
    hours: 'Heures',
    runs: 'Impressions',
    failedRuns: 'Ratées',
    failureRate: 'Taux d’échec',
    utilisation: 'Utilisation',
    empty: 'Aucune imprimante pour l’instant.',
    trackingOff: 'Le suivi de consommation est désactivé, donc aucun temps d’imprimante n’est enregistré.',
  },
  value: {
    title: 'Valeur',
    finished: 'Travail terminé',
    finishedNote: (quoted, estimated) => `${quoted} facturés, ${estimated} estimés`,
    cost: 'Coût d’impression',
    costNote: 'Matière et temps d’imprimante consommés sur la période',
    difference: 'Différence',
    otherCurrency: (amount, currency) => `Également ${amount} facturés en ${currency}, sans conversion.`,
    unpriced: (count) =>
      count === 1
        ? '1 exemplaire terminé n’a ni facturation ni estimation, il compte donc pour rien.'
        : `${count} exemplaires terminés n’ont ni facturation ni estimation, ils comptent donc pour rien.`,
  },
  sources: {
    title: 'Demandes par origine',
    source: 'Origine',
    requests: 'Demandes',
    board: 'Tableau',
  },
  csv: {
    hours: 'Heures',
  },
}
