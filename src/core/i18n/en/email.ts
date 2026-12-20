export const email = {
  footer: (workspaceName: string) => `Sent by ${workspaceName} through STL Quest.`,
  printReady: {
    subject: (copies: number, workspaceName: string) =>
      copies === 1 ? `Your print is ready in ${workspaceName}` : `Your prints are ready in ${workspaceName}`,
    intro: (copies: number, workspaceName: string) =>
      copies === 1
        ? `A copy of your requests is ready to collect in ${workspaceName}:`
        : `${copies} copies of your requests are ready to collect in ${workspaceName}:`,
    item: (name: string, copies: number) => `${name} (${copies} ${copies === 1 ? 'copy' : 'copies'})`,
    partialItem: (name: string, copies: number, quantity: number) => `${name} (${copies} of ${quantity} copies)`,
    note: 'You can turn these emails off from your STL Quest account settings.',
    templateSubject: (workspaceName: string) => `Your prints are ready in ${workspaceName}`,
    templateIntro: (name: string, workspaceName: string) => `Hi ${name}, your prints are ready to collect in ${workspaceName}:`,
  },
  requestConfirmation: {
    subject: (workspaceName: string) => `Confirm your print request to ${workspaceName}`,
    intro: (workspaceName: string) => `Confirm your email so ${workspaceName} can take your print request.`,
    action: 'Confirm your request',
    note: 'If you did not ask for this print, you can ignore this email.',
  },
  stage: {
    names: { received: 'Received', printing: 'Printing', finishing: 'Finishing', ready: 'Ready', archived: 'Archived' },
    received: {
      subject: (request: string, workspaceName: string) => `${workspaceName} received your request for ${request}`,
      intro: (request: string, workspaceName: string) => `${workspaceName} received your request for ${request} and added it to the queue.`,
      templateSubject: (workspaceName: string) => `${workspaceName} received your request`,
      templateIntro: (name: string, workspaceName: string) =>
        `Hi ${name}, ${workspaceName} received your request and added it to the queue:`,
    },
    printing: {
      subject: (request: string) => `${request} is printing`,
      intro: (request: string, workspaceName: string) => `${workspaceName} started printing ${request}.`,
      templateSubject: (workspaceName: string) => `Your request is printing at ${workspaceName}`,
      templateIntro: (name: string, workspaceName: string) => `Hi ${name}, ${workspaceName} started printing your request:`,
    },
    finishing: {
      subject: (request: string) => `${request} is being finished`,
      intro: (request: string, workspaceName: string) =>
        `${workspaceName} printed ${request} and is finishing it, so it will be ready soon.`,
      templateSubject: (workspaceName: string) => `Your request is being finished at ${workspaceName}`,
      templateIntro: (name: string, workspaceName: string) => `Hi ${name}, ${workspaceName} is finishing your request:`,
    },
    archived: {
      subject: (request: string) => `${request} is closed`,
      intro: (request: string, workspaceName: string) => `${workspaceName} closed your request for ${request}.`,
      templateSubject: (workspaceName: string) => `Your request at ${workspaceName} is closed`,
      templateIntro: (name: string, workspaceName: string) => `Hi ${name}, ${workspaceName} closed your request:`,
    },
    action: 'Follow your request',
    contactNote: (workspaceName: string) => `You get these emails because ${workspaceName} took a print request from you.`,
    unsubscribe: 'Stop emails about this request',
  },
  invite: {
    subject: (workspaceName: string) => `You are invited to ${workspaceName} on STL Quest`,
    intro: (workspaceName: string) => `You have been invited to send print requests to ${workspaceName} on STL Quest.`,
    action: 'Create your account',
    note: 'This single-use link expires in seven days.',
  },
  webhookSwitchedOff: {
    subject: (workspaceName: string) => `A webhook endpoint in ${workspaceName} was switched off`,
    intro: (workspaceName: string) =>
      `Every delivery to this webhook endpoint in ${workspaceName} failed for three days, so STL Quest switched it off:`,
    action: 'Open webhook settings',
    note: 'Its deliveries wait until an admin switches it back on, and the delivery log keeps them for 30 days.',
  },
  mailServerTest: {
    subject: (workspaceName: string) => `${workspaceName} can send email from your mail server`,
    intro: (workspaceName: string) =>
      `STL Quest signed in to your mail server and sent this message, so invitations and emails to requesters from ${workspaceName} now come from it.`,
    note: 'You can change or remove the mail server from the Email settings in STL Quest.',
  },
  auth: {
    expiry: 'This link expires in one hour.',
    resetPassword: {
      subject: 'Reset your STL Quest password',
      text: (url: string) => `Reset your STL Quest password using this link: ${url}`,
      html: 'Reset your STL Quest password using the link below.',
      action: 'Reset password',
    },
    verifyEmail: {
      subject: 'Verify your STL Quest email address',
      text: (url: string) => `Verify your STL Quest email address using this link: ${url}`,
      html: 'Verify your STL Quest email address using the link below.',
      action: 'Verify email address',
    },
  },
}
