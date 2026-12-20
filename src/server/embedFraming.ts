import { basePath } from '../basePath'
import { stripBasePath } from '../core/basePath'
import { openRequestForm } from '../core/requestForm'
import { app } from './app'
import { logger } from './logger'

const FORM_PAGE = /^\/r\/([^/]+)\/?$/

/** Whether `pathname`, as the router sees it under `BASE_PATH`, is a public request form's page. */
export function isFormPage(pathname: string) {
  return formSlug(pathname) !== undefined
}

function formSlug(pathname: string) {
  const path = stripBasePath(basePath(), pathname)
  return (path && FORM_PAGE.exec(path)?.[1]) || undefined
}

/**
 * The sites that may frame the page at `pathname`: the allowlist of the workspace whose public request form it is, while
 * that form is open. Undefined for every other page, for a form nobody may frame, and when the allowlist cannot be read,
 * so the restrictive default holds.
 */
export async function formFrameAncestors(pathname: string): Promise<string[] | undefined> {
  try {
    return await allowlist(pathname)
  } catch (error) {
    logger.error({ err: error, event: 'form_framing_failed', outcome: 'error' }, 'could not read who may frame a request form')
    return undefined
  }
}

async function allowlist(pathname: string) {
  // The router sees each page under `BASE_PATH`, as the snippet links to it.
  const slug = formSlug(pathname)
  if (!slug) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(slug)
  } catch {
    return undefined
  }
  const instance = await app()
  const workspace = await instance.repository.workspaceBySlug(decoded)
  if (!workspace) return undefined
  // Read straight from the settings, so a page view builds no workspace runtime just to answer a header.
  const form = await openRequestForm(await instance.repository.scoped(workspace.id))
  return form?.embedOrigins.length ? form.embedOrigins : undefined
}
