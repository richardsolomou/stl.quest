import type { Messages } from './i18n'
import { WORKSPACE_ROLES, type Role, type WorkspaceRole } from './types'

export function workspaceSlug(name: string) {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || 'workspace'
}

/** Bounds every stored workspace name, so the name an owner types to confirm a deletion always fits the same limit. */
export const MAX_WORKSPACE_NAME_LENGTH = 80

/** Shortens a name to `maxLength` UTF-16 units, the unit validation counts, without splitting a surrogate pair. */
export function truncateWorkspaceName(name: string, maxLength = MAX_WORKSPACE_NAME_LENGTH) {
  let truncated = ''
  for (const character of name) {
    if (truncated.length + character.length > maxLength) break
    truncated += character
  }
  return truncated.trimEnd()
}

/** Named once at creation in the creator's language; it is ordinary data afterwards and can be renamed. */
export function personalWorkspaceName(userName: string, t: Messages['common']) {
  const owner = truncateWorkspaceName(userName.trim(), MAX_WORKSPACE_NAME_LENGTH - t.personalWorkspace('').length)
  return owner ? t.personalWorkspace(owner) : t.myWorkspace
}

export const MEMBER_ACTIVITY_INTERVAL_MS = 60 * 60 * 1000

export interface OwnedWorkspace {
  id: string
  name: string
  ownerCount: number
  memberCount: number
}

/**
 * Deleting an account must not leave a workspace without an owner. A workspace the account owns alone is
 * deleted with it when nobody else belongs to it, and blocks the deletion when other members remain.
 */
export function accountDeletionWorkspaces(owned: OwnedWorkspace[]) {
  const soleOwned = owned.filter((workspace) => workspace.ownerCount === 1)
  const blocking = soleOwned.filter((workspace) => workspace.memberCount > 1)
  return {
    blocking: blocking.map(({ name }) => name),
    removed: soleOwned.filter((workspace) => workspace.memberCount === 1),
  }
}

/**
 * Nobody can grant the super admin role, so the only super admin cannot leave while other accounts remain: the
 * installation would have nobody to administer it. The last account can go, which returns it to first-run setup.
 */
export function leavesNoSuperAdmin(superAdmin: boolean, others: { accounts: number; superAdmins: number }) {
  return superAdmin && others.superAdmins === 0 && others.accounts > 0
}

/** Whether a stored workspace role is one this release knows. Another release, or a hand edit, can store any other text. */
export function isWorkspaceRole(role: unknown): role is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly unknown[]).includes(role)
}

/**
 * The rights a stored workspace role grants: only owners and admins administer a workspace, and a member, or a role
 * this release does not know, only requests. The server authorizes with it and the members screen shows it.
 */
export function workspaceAccess(role: unknown): Role {
  return role === 'owner' || role === 'admin' ? 'admin' : 'requester'
}

/** The role to show for a stored one: a role this release does not know shows as the role whose access it gets. */
export function shownWorkspaceRole(role: unknown): WorkspaceRole {
  if (isWorkspaceRole(role)) return role
  return workspaceAccess(role) === 'admin' ? 'admin' : 'member'
}
