import { importPKCS8, SignJWT } from 'jose'
import { z } from 'zod'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/playintegrity'
const REQUEST_MS = 5000
/** How old a verdict may be: the shell asks for it moments before it starts, so anything older is a replay. */
const VERDICT_MS = 2 * 60 * 1000

const serviceAccountSchema = z.object({ client_email: z.string().min(1), private_key: z.string().min(1) })
export type PlayServiceAccount = z.infer<typeof serviceAccountSchema>

/** A Google service account from its JSON key in base64, or a refusal naming the variable `name` it came from. */
export function playServiceAccount(value: string, name: string) {
  const parsed = serviceAccountSchema.safeParse(
    (() => {
      try {
        return JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as unknown
      } catch {
        return null
      }
    })(),
  )
  if (!parsed.success) throw new Error(`${name} must be a base64 Google service account JSON key`)
  return parsed.data
}

const verdictSchema = z.object({
  tokenPayloadExternal: z.object({
    requestDetails: z.object({
      requestPackageName: z.string(),
      requestHash: z.string().optional(),
      timestampMillis: z.coerce.number(),
    }),
    appIntegrity: z.object({
      appRecognitionVerdict: z.string(),
      packageName: z.string().optional(),
      certificateSha256Digest: z.array(z.string()).optional(),
    }),
    deviceIntegrity: z.object({ deviceRecognitionVerdict: z.array(z.string()).optional() }).optional(),
    /** Present on a license tester's verdict, which Play Console answers as it was set to, whatever the device. */
    testingDetails: z.object({ isTestingResponse: z.boolean() }).optional(),
  }),
})
export type PlayVerdict = z.infer<typeof verdictSchema>

/**
 * Whether Google's decoded verdict shows the request came from this package, signed by one of its certificates, as Play
 * installed it, on a device that meets device integrity, asking for exactly this request hash within the last two
 * minutes, and not a license tester's verdict, which Play Console makes up. Play licensing is not required: the app is
 * free, and side-loaded copies already fail recognition.
 */
export function acceptsPlayVerdict(
  verdict: PlayVerdict,
  expected: { packageName: string; requestHash: string; certificates: readonly Buffer[]; now?: number },
) {
  const { requestDetails, appIntegrity, deviceIntegrity, testingDetails } = verdict.tokenPayloadExternal
  const age = (expected.now ?? Date.now()) - requestDetails.timestampMillis
  const digests = (appIntegrity.certificateSha256Digest ?? []).map((digest) => Buffer.from(digest, 'base64'))
  return (
    requestDetails.requestPackageName === expected.packageName &&
    requestDetails.requestHash === expected.requestHash &&
    age >= -VERDICT_MS &&
    age <= VERDICT_MS &&
    appIntegrity.appRecognitionVerdict === 'PLAY_RECOGNIZED' &&
    appIntegrity.packageName === expected.packageName &&
    digests.some((digest) => expected.certificates.some((certificate) => certificate.equals(digest))) &&
    (deviceIntegrity?.deviceRecognitionVerdict ?? []).includes('MEETS_DEVICE_INTEGRITY') &&
    testingDetails?.isTestingResponse !== true
  )
}

/** Decodes integrity tokens through Google's server API, with one cached access token per service account. */
export function playIntegrityDecoder(account: PlayServiceAccount, packageName: string) {
  let cached: { token: string; expiresAt: number } | null = null
  const accessToken = async () => {
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
    const now = Math.floor(Date.now() / 1000)
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(account.client_email)
      .setAudience(TOKEN_URL)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(await importPKCS8(account.private_key, 'RS256'))
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(REQUEST_MS),
    })
    if (!response.ok) throw new Error(`Google refused the Play Integrity credential (${response.status})`)
    const body = z.object({ access_token: z.string(), expires_in: z.number() }).parse(await response.json())
    cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 }
    return cached.token
  }
  return async (integrityToken: string): Promise<PlayVerdict> => {
    const response = await fetch(`https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ integrity_token: integrityToken }),
      signal: AbortSignal.timeout(REQUEST_MS),
    })
    if (!response.ok) throw new Error(`Google could not decode the integrity token (${response.status})`)
    return verdictSchema.parse(await response.json())
  }
}
