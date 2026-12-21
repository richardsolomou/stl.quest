import { describe, expect, it } from 'vitest'
import {
  accountDeletionWorkspaces,
  isWorkspaceRole,
  leavesNoSuperAdmin,
  MAX_WORKSPACE_NAME_LENGTH,
  personalWorkspaceName,
  shownWorkspaceRole,
  truncateWorkspaceName,
  workspaceAccess,
  workspaceSlug,
} from './workspaces'
import { messagesFor } from './i18n'
import { WORKSPACE_ROLES } from './types'

const en = messagesFor('en').common

describe('workspace identity', () => {
  it('creates a stable URL slug', () => {
    expect(workspaceSlug('  Café & Models  ')).toBe('cafe-models')
  })

  it('uses a fallback when the name has no slug characters', () => {
    expect(workspaceSlug('工作室')).toBe('workspace')
  })
})

describe('workspace names', () => {
  it('names a personal workspace after its owner', () => {
    expect(personalWorkspaceName('  Ada  ', en)).toBe("Ada's workspace")
  })

  it('names a personal workspace in the creator language', () => {
    expect(personalWorkspaceName('Jonas', messagesFor('de').common)).toBe('Arbeitsbereich von Jonas')
  })

  it('keeps a long French personal workspace name within the limit', () => {
    expect(personalWorkspaceName('L'.repeat(300), messagesFor('fr').common)).toHaveLength(MAX_WORKSPACE_NAME_LENGTH)
  })

  it('names a personal workspace without an owner name generically', () => {
    expect(personalWorkspaceName('   ', en)).toBe('My workspace')
  })

  it('keeps a personal workspace named after a long user name within the limit', () => {
    expect(personalWorkspaceName('L'.repeat(300), en)).toBe(`${'L'.repeat(MAX_WORKSPACE_NAME_LENGTH - 12)}'s workspace`)
  })

  it('does not split a surrogate pair when shortening a name', () => {
    expect(truncateWorkspaceName(`${'a'.repeat(MAX_WORKSPACE_NAME_LENGTH - 1)}🦖`)).toBe('a'.repeat(MAX_WORKSPACE_NAME_LENGTH - 1))
  })
})

describe('account deletion workspaces', () => {
  it('removes solo workspaces, blocks shared sole-owned workspaces, and keeps co-owned workspaces', () => {
    const solo = { id: 'solo', name: 'Solo', ownerCount: 1, memberCount: 1 }
    const shared = { id: 'shared', name: 'Shared', ownerCount: 1, memberCount: 3 }
    const coOwned = { id: 'co-owned', name: 'Co-owned', ownerCount: 2, memberCount: 2 }

    expect(accountDeletionWorkspaces([solo, shared, coOwned])).toEqual({
      blocking: ['Shared'],
      removed: [solo],
    })
    expect(accountDeletionWorkspaces([solo, coOwned]).blocking).toEqual([])
  })
})

describe('super admin succession', () => {
  it('refuses to remove the only super admin while other accounts remain', () => {
    expect(leavesNoSuperAdmin(true, { accounts: 2, superAdmins: 0 })).toBe(true)
  })

  it('lets a super admin go when another super admin remains', () => {
    expect(leavesNoSuperAdmin(true, { accounts: 2, superAdmins: 1 })).toBe(false)
  })

  it('lets the last account go, so the installation returns to first-run setup', () => {
    expect(leavesNoSuperAdmin(true, { accounts: 0, superAdmins: 0 })).toBe(false)
  })

  it('never blocks an account that is not a super admin', () => {
    expect(leavesNoSuperAdmin(false, { accounts: 2, superAdmins: 0 })).toBe(false)
  })
})

describe('workspace roles', () => {
  it('gives owners and admins admin rights, members requester rights, and any other stored role no admin rights', () => {
    expect(workspaceAccess('owner')).toBe('admin')
    expect(workspaceAccess('admin')).toBe('admin')
    expect(workspaceAccess('member')).toBe('requester')
    expect(workspaceAccess('admin,member')).toBe('requester')
    expect(workspaceAccess('auditor')).toBe('requester')
    expect(workspaceAccess('')).toBe('requester')
    expect(workspaceAccess(undefined)).toBe('requester')
  })

  it('knows only the roles this release stores', () => {
    expect(['owner', 'admin', 'member'].every(isWorkspaceRole)).toBe(true)
    expect(isWorkspaceRole('admin,member')).toBe(false)
    expect(isWorkspaceRole('Admin')).toBe(false)
    expect(isWorkspaceRole(undefined)).toBe(false)
  })

  it('shows a stored role this release does not know as the member access it gets', () => {
    expect(WORKSPACE_ROLES.map(shownWorkspaceRole)).toEqual(['owner', 'admin', 'member'])
    expect(shownWorkspaceRole('admin,member')).toBe('member')
    expect(shownWorkspaceRole('Admin')).toBe('member')
    expect(shownWorkspaceRole(undefined)).toBe('member')
  })
})
