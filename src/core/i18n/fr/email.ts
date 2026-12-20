import type { email as en } from '../en/email'

export const email: typeof en = {
  footer: (workspaceName) => `Envoyé par ${workspaceName} via STL Quest.`,
  printReady: {
    subject: (copies, workspaceName) =>
      copies <= 1 ? `Votre impression est prête dans ${workspaceName}` : `Vos impressions sont prêtes dans ${workspaceName}`,
    intro: (copies, workspaceName) =>
      copies <= 1
        ? `Une copie de vos demandes est prête à être récupérée dans ${workspaceName} :`
        : `${copies} copies de vos demandes sont prêtes à être récupérées dans ${workspaceName} :`,
    item: (name, copies) => `${name} (${copies} ${copies <= 1 ? 'copie' : 'copies'})`,
    partialItem: (name, copies, quantity) => `${name} (${copies} copie${copies <= 1 ? '' : 's'} sur ${quantity})`,
    note: 'Vous pouvez désactiver ces e-mails dans les paramètres de votre compte STL Quest.',
    templateSubject: (workspaceName) => `Vos impressions sont prêtes dans ${workspaceName}`,
    templateIntro: (name, workspaceName) => `Bonjour ${name}, vos impressions sont prêtes à être récupérées dans ${workspaceName} :`,
  },
  requestConfirmation: {
    subject: (workspaceName) => `Confirmez votre demande d’impression à ${workspaceName}`,
    intro: (workspaceName) =>
      `Confirmez votre adresse e-mail pour que ${workspaceName} puisse prendre en charge votre demande d’impression.`,
    action: 'Confirmer votre demande',
    note: 'Si vous n’avez pas demandé cette impression, vous pouvez ignorer cet e-mail.',
  },
  stage: {
    names: { received: 'Reçue', printing: 'En impression', finishing: 'En finition', ready: 'Prête', archived: 'Archivée' },
    received: {
      subject: (request, workspaceName) => `${workspaceName} a reçu votre demande pour ${request}`,
      intro: (request, workspaceName) => `${workspaceName} a reçu votre demande pour ${request} et l’a ajoutée à la file d’attente.`,
      templateSubject: (workspaceName) => `${workspaceName} a reçu votre demande`,
      templateIntro: (name, workspaceName) => `Bonjour ${name}, ${workspaceName} a reçu votre demande et l’a ajoutée à la file d’attente :`,
    },
    printing: {
      subject: (request) => `${request} est en impression`,
      intro: (request, workspaceName) => `${workspaceName} a commencé à imprimer ${request}.`,
      templateSubject: (workspaceName) => `Votre demande est en impression chez ${workspaceName}`,
      templateIntro: (name, workspaceName) => `Bonjour ${name}, ${workspaceName} a commencé à imprimer votre demande :`,
    },
    finishing: {
      subject: (request) => `${request} est en finition`,
      intro: (request, workspaceName) => `${workspaceName} a imprimé ${request} et le termine : il sera bientôt prêt.`,
      templateSubject: (workspaceName) => `Votre demande est en finition chez ${workspaceName}`,
      templateIntro: (name, workspaceName) => `Bonjour ${name}, ${workspaceName} termine votre demande :`,
    },
    archived: {
      subject: (request) => `${request} est clôturée`,
      intro: (request, workspaceName) => `${workspaceName} a clôturé votre demande pour ${request}.`,
      templateSubject: (workspaceName) => `Votre demande chez ${workspaceName} est clôturée`,
      templateIntro: (name, workspaceName) => `Bonjour ${name}, ${workspaceName} a clôturé votre demande :`,
    },
    action: 'Suivre votre demande',
    contactNote: (workspaceName) =>
      `Vous recevez ces e-mails car ${workspaceName} a pris en charge une demande d’impression de votre part.`,
    unsubscribe: 'Ne plus recevoir d’e-mails sur cette demande',
  },
  invite: {
    subject: (workspaceName) => `Vous êtes invité à rejoindre ${workspaceName} sur STL Quest`,
    intro: (workspaceName) => `Vous avez été invité à envoyer des demandes d’impression à ${workspaceName} sur STL Quest.`,
    action: 'Créer votre compte',
    note: 'Ce lien à usage unique expire dans sept jours.',
  },
  webhookSwitchedOff: {
    subject: (workspaceName) => `Un point de terminaison webhook de ${workspaceName} a été désactivé`,
    intro: (workspaceName) =>
      `Chaque envoi vers ce point de terminaison webhook de ${workspaceName} a échoué pendant trois jours, STL Quest l’a donc désactivé :`,
    action: 'Ouvrir les paramètres des webhooks',
    note: 'Ses envois attendent qu’un admin le réactive, et le journal des envois les conserve 30 jours.',
  },
  mailServerTest: {
    subject: (workspaceName) => `${workspaceName} peut envoyer des e-mails depuis votre serveur de messagerie`,
    intro: (workspaceName) =>
      `STL Quest s’est connecté à votre serveur de messagerie et a envoyé ce message : les invitations et les e-mails aux demandeurs de ${workspaceName} passent désormais par lui.`,
    note: 'Vous pouvez modifier ou supprimer le serveur de messagerie dans les paramètres E-mail de STL Quest.',
  },
  auth: {
    expiry: 'Ce lien expire dans une heure.',
    resetPassword: {
      subject: 'Réinitialisez votre mot de passe STL Quest',
      text: (url) => `Réinitialisez votre mot de passe STL Quest à l’aide de ce lien : ${url}`,
      html: 'Réinitialisez votre mot de passe STL Quest à l’aide du lien ci-dessous.',
      action: 'Réinitialiser le mot de passe',
    },
    verifyEmail: {
      subject: 'Vérifiez votre adresse e-mail STL Quest',
      text: (url) => `Vérifiez votre adresse e-mail STL Quest à l’aide de ce lien : ${url}`,
      html: 'Vérifiez votre adresse e-mail STL Quest à l’aide du lien ci-dessous.',
      action: 'Vérifier l’adresse e-mail',
    },
  },
}
