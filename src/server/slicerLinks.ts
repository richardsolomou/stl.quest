import { z } from 'zod'
import { signClaims, verifyClaims } from './signedClaims'

/** Long enough for a slicer to start and fetch the file, short enough that a leaked link soon stops working. */
export const SLICER_LINK_TTL_MS = 5 * 60_000

/** A link opens one request's model, or one plate's models combined into a single file. */
export type SlicerLinkClaims = { workspaceId: string; userId: string } & ({ requestId: string } | { plateId: string })

const id = z.string().min(1).max(200)
const common = { workspaceId: id, userId: id, expiresAt: z.number().int() }
const claimsSchema = z.union([z.strictObject({ ...common, requestId: id }), z.strictObject({ ...common, plateId: id })])

const PURPOSE = 'stlquest-slicer-link'

/**
 * A path a slicer can download a request's model or a plate's file from without the browser session. The signature is the last
 * segment because OrcaSlicer names the saved file after that segment when it has an extension, and only otherwise
 * takes the server's Content-Disposition name; base64url has no dots, so it never does.
 */
export function signSlicerLink(secret: string, claims: SlicerLinkClaims, now = Date.now()) {
  const { payload, signature } = signClaims(secret, PURPOSE, { ...claims, expiresAt: now + SLICER_LINK_TTL_MS })
  return `/api/slicer/${payload}/${signature}`
}

/** The claims a link was signed with, or undefined when it was altered, signed by another deployment, or has expired. */
export function verifySlicerLink(secret: string, payload: string, signed: string, now = Date.now()) {
  return verifyClaims(secret, PURPOSE, claimsSchema, payload, signed, now)
}
