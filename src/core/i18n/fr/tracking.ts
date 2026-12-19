import type { tracking as en } from '../en/tracking'

export const tracking: typeof en = {
  copies: (count) => `${count} ${count === 1 ? 'exemplaire' : 'exemplaires'}`,
  stagesHeading: 'Où en sont vos exemplaires',
  allReady: 'Tous les exemplaires sont prêts.',
  archived: 'Cette demande est terminée.',
  updates: 'Cette page se met à jour toute seule.',
  notFoundTitle: 'Lien de suivi introuvable',
  notFound: 'Ce lien est erroné ou a été remplacé. Demandez le lien actuel à la personne qui l’imprime.',
  contact: {
    toggle: 'Pour une personne sans compte',
    name: 'Son nom',
    email: 'Son e-mail',
    hint: 'Elle suit la demande grâce à son lien de suivi. Seuls les admins voient l’e-mail.',
    invalid: 'Saisissez son nom et un e-mail valide.',
    remove: 'Retirer',
  },
  link: {
    label: 'Suivi',
    hint: 'Toute personne qui a ce lien voit où en sont les exemplaires, sans se connecter.',
    rotate: 'Nouveau lien',
    rotateTitle: 'Remplacer le lien de suivi ?',
    rotateDescription: 'Le lien actuel cesse de fonctionner immédiatement. Toute personne qui suit cette demande aura besoin du nouveau.',
    rotateConfirm: 'Remplacer le lien',
    rotateFailed: 'Le lien n’a pas pu être remplacé',
    rotateFailedHint: 'Le lien actuel fonctionne toujours. Réessayez dans un instant.',
    noAccount: 'Sans compte',
  },
}
