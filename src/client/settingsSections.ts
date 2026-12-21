// Kept apart from the panes so route guards and navigation can name sections without bundling every pane.

export const settingsSections = [
  'board',
  'printers',
  'equipment',
  'consumables',
  'pricing',
  'slicer-estimates',
  'users',
  'request-form',
  'notifications',
  'email',
  'storage',
  'spoolman',
  'bambuddy',
  'online-stores',
  'api',
  'webhooks',
] as const
export type SettingsSection = (typeof settingsSections)[number]

/** Workspace settings by the job they serve: who uses the workspace, what it prints with, and what it connects to. */
export const settingsSectionGroups = [
  { id: 'workspace', sections: ['board', 'users', 'request-form', 'notifications'] },
  { id: 'production', sections: ['printers', 'equipment', 'consumables', 'pricing', 'slicer-estimates'] },
  { id: 'connections', sections: ['email', 'storage', 'spoolman', 'bambuddy', 'online-stores', 'api', 'webhooks'] },
] as const satisfies { id: string; sections: SettingsSection[] }[]

export function isSettingsSection(value: string): value is SettingsSection {
  return settingsSections.includes(value as SettingsSection)
}

export const superAdminSections = ['overview', 'users', 'workspaces', 'integrations', 'telemetry', 'diagnostics'] as const
export type SuperAdminSection = (typeof superAdminSections)[number]

export function isSuperAdminSection(value: string): value is SuperAdminSection {
  return superAdminSections.includes(value as SuperAdminSection)
}
