import {
  account,
  invitation,
  member,
  memberNotificationPreferences,
  organization,
  rateLimit,
  session,
  subscription,
  twoFactor,
  user,
  userOnboarding,
  verification,
  workspaceOnboarding,
} from './auth'
import { assetGenerationJobs } from './analysis'
import {
  consumables,
  equipment,
  pendingOrders,
  printers,
  stores,
  spoolmanConnections,
  spoolmanLinks,
  spoolmanRestocks,
  spoolmanSpools,
} from './inventory'
import {
  managedStorageAccounts,
  managedStorageEntitlements,
  managedStorageUsage,
  operations,
  plateItems,
  plates,
  printGroupItems,
  printGroups,
  printJobs,
  requests,
  requestStatuses,
  uploadSessions,
  usageEvents,
} from './production'
import { assetMigrations, dataMigrations, deploymentSettings, invites, settings } from './settings'
import { webhookDeliveries, webhookEndpoints, webhookOutbox } from './webhooks'

export * from './analysis'
export * from './auth'
export * from './inventory'
export * from './production'
export * from './settings'
export * from './webhooks'

export const schema = {
  account,
  assetGenerationJobs,
  assetMigrations,
  consumables,
  dataMigrations,
  deploymentSettings,
  equipment,
  invites,
  invitation,
  member,
  memberNotificationPreferences,
  managedStorageAccounts,
  managedStorageUsage,
  managedStorageEntitlements,
  operations,
  plateItems,
  plates,
  printGroupItems,
  pendingOrders,
  printGroups,
  printJobs,
  printers,
  organization,
  rateLimit,
  requests,
  requestStatuses,
  session,
  settings,
  stores,
  spoolmanConnections,
  spoolmanLinks,
  spoolmanRestocks,
  spoolmanSpools,
  subscription,
  twoFactor,
  uploadSessions,
  usageEvents,
  user,
  userOnboarding,
  verification,
  webhookDeliveries,
  webhookEndpoints,
  webhookOutbox,
  workspaceOnboarding,
}
