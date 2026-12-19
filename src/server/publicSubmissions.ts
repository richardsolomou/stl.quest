import { confirmationPath, type PublicSubmission } from '../core/requestForm'
import { newTrackingToken } from '../core/tracking'
import { app, hashToken } from './app'
import { hostedDeployment } from './hosted'
import { logger } from './logger'
import { readEmailBranding, sendRequestConfirmationEmail, workspaceMailer } from './notifications'
import { publicUrl } from './origins'
import { clientAddress, publicSubmissionLimiter, turnstileVerifier, type CaptchaVerifier } from './publicRequestForm'
import { readRequestFormCaptcha } from './requestFormCaptcha'
import { serverMessages } from './locale'

type AppInstance = Awaited<ReturnType<typeof app>>

/**
 * What the form tells a visitor after a submission it took: `sent` when a confirmation email went out, `notNeeded` when the
 * address confirmed before, `unavailable` when the workspace cannot send email or sending failed.
 */
export type PublicConfirmation = 'sent' | 'notNeeded' | 'unavailable'

export type PublicSubmissionInput = PublicSubmission & {
  workspaceSlug: string
  /** A field people never see, so only a bot fills it in. */
  website?: string
  captchaToken?: string
}

const takePublicSubmission = publicSubmissionLimiter()

/**
 * Takes a visitor's submission to a workspace's public form: within the visitor's and the workspace's rate limits, past
 * the honeypot and the workspace's captcha, and through the service's checks. A new address gets a confirmation email.
 */
export async function submitPublicFormRequest(
  instance: AppInstance,
  request: Request,
  { workspaceSlug, website, captchaToken, ...submission }: PublicSubmissionInput,
  {
    take = takePublicSubmission,
    verifyCaptcha = turnstileVerifier,
  }: { take?: typeof takePublicSubmission; verifyCaptcha?: CaptchaVerifier } = {},
) {
  const address = clientAddress(request)
  const workspace = await instance.repository.workspaceBySlug(workspaceSlug)
  // Guessed slugs spend the visitor's share too, so the answer never tells which workspaces exist.
  const limit = take(workspace?.id ?? 'unknown-workspace', address)
  if (!limit.allowed) return { status: 'rate-limited' as const, retryAfterSeconds: limit.retryAfterSeconds }
  const context = await instance.publicFormBySlug(workspaceSlug)
  if (!context) throw new Response(serverMessages().server.workspace.notFound, { status: 404 })
  // A filled honeypot is a bot: it gets the answer a new address gets, and nothing is stored or sent.
  if (website?.trim()) {
    logger.info({ event: 'public_request_honeypot', workspace_id: context.workspace.id }, 'public request form honeypot filled in')
    return { status: 'submitted' as const, confirmation: 'sent' as PublicConfirmation }
  }
  const captcha = await readRequestFormCaptcha(context.repository)
  if (captcha && !(captchaToken && (await verifyCaptcha(captcha.secretKey, captchaToken, address).catch(() => false))))
    return { status: 'captcha' as const }
  // The raw token exists only in the email; the request keeps its hash.
  const token = newTrackingToken()
  const result = await context.service.submitPublicRequest(submission, hashToken(token), (uploadId) => stageGuestUpload(instance, uploadId))
  if (result.status !== 'submitted') return result
  if ('uploadId' in submission.model) await context.assetQueue.enqueue(result.requestId)
  if (result.confirmed) return { status: 'submitted' as const, confirmation: 'notNeeded' as PublicConfirmation }
  const confirmation = await sendConfirmation(instance, context, request, { requestId: result.requestId, token })
  return { status: 'submitted' as const, confirmation }
}

/**
 * Puts a finished guest upload's file where staging finishes uploads from, the way a member's upload is adopted, or answers
 * undefined when the tus upload is gone or never finished.
 */
async function stageGuestUpload(instance: AppInstance, uploadId: string) {
  const part = instance.staging.uploadPart(uploadId)
  if ((await instance.staging.size(part)) > 0) return part
  const upload = await instance.uploadDatastore.getUpload(uploadId).catch(() => undefined)
  if (!upload?.size || upload.offset !== upload.size || !upload.storage?.path) return undefined
  await instance.staging.adoptUpload(upload.storage.path, part)
  return part
}

async function sendConfirmation(
  instance: AppInstance,
  context: NonNullable<Awaited<ReturnType<AppInstance['publicFormBySlug']>>>,
  request: Request,
  { requestId, token }: { requestId: string; token: string },
): Promise<PublicConfirmation> {
  const mailer = await workspaceMailer(context.repository, instance.emailDelivery, hostedDeployment())
  const stored = await context.repository.getRequest(requestId)
  if (!mailer || !stored?.contact) return 'unavailable'
  try {
    await sendRequestConfirmationEmail(mailer, await readEmailBranding(context.repository), {
      to: stored.contact.email,
      workspaceName: context.workspace.name,
      requestName: stored.name,
      url: publicUrl(request, confirmationPath(token)),
    })
    return 'sent'
  } catch (error) {
    // The request stays, unconfirmed; the operator still sees it and can reach the contact.
    logger.error(
      { err: error, event: 'public_request_confirmation_failed', outcome: 'error', workspace_id: context.workspace.id },
      'could not send a public request confirmation',
    )
    return 'unavailable'
  }
}

/** The public request a confirmation link opens, as its page shows it, or null once the link was used or never existed. */
export async function publicRequestConfirmation(instance: AppInstance, token: string) {
  const context = await instance.confirmationWorkspace(hashToken(token))
  const request = context && (await context.repository.getRequest(context.requestId))
  return request ? { workspaceName: context.workspace.name, requestName: request.name } : null
}

/** Confirms the public request a confirmation link names; false once the link was used or never existed. */
export async function confirmPublicFormRequest(instance: AppInstance, token: string) {
  const tokenHash = hashToken(token)
  const context = await instance.confirmationWorkspace(tokenHash)
  return Boolean(context && (await context.service.confirmPublicRequest(tokenHash)))
}
