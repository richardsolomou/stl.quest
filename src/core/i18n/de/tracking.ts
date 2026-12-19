import type { tracking as en } from '../en/tracking'

export const tracking: typeof en = {
  copies: (count) => `${count} ${count === 1 ? 'Exemplar' : 'Exemplare'}`,
  stagesHeading: 'Wo Ihre Exemplare stehen',
  allReady: 'Alle Exemplare sind fertig.',
  archived: 'Diese Anfrage ist abgeschlossen.',
  updates: 'Diese Seite aktualisiert sich von selbst.',
  notFoundTitle: 'Tracking-Link nicht gefunden',
  notFound: 'Dieser Link ist falsch oder wurde ersetzt. Fragen Sie die Person, die druckt, nach dem aktuellen Link.',
  contact: {
    toggle: 'Für jemanden ohne Konto',
    name: 'Name',
    email: 'E-Mail',
    hint: 'Die Person verfolgt die Anfrage über ihren Tracking-Link. Nur Admins sehen die E-Mail.',
    invalid: 'Geben Sie einen Namen und eine gültige E-Mail ein.',
    remove: 'Entfernen',
  },
  link: {
    label: 'Tracking',
    hint: 'Wer diesen Link hat, sieht ohne Anmeldung, wie weit die Exemplare sind.',
    rotate: 'Neuer Link',
    rotateTitle: 'Tracking-Link ersetzen?',
    rotateDescription: 'Der aktuelle Link funktioniert sofort nicht mehr. Wer diese Anfrage verfolgt, braucht den neuen.',
    rotateConfirm: 'Link ersetzen',
    rotateFailed: 'Der Link konnte nicht ersetzt werden',
    rotateFailedHint: 'Der aktuelle Link funktioniert weiterhin. Versuchen Sie es gleich noch einmal.',
    noAccount: 'Ohne Konto',
  },
}
