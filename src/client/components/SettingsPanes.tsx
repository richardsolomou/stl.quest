import type { Identity } from '../../core/types'
import type { SettingsSection } from '../settingsSections'
import { BoardPane } from './settings/BoardPane'
import { ConsumablesPane } from './settings/ConsumablesPane'
import { EmailPane } from './settings/EmailPane'
import { NotificationsPane } from './settings/NotificationsPane'
import { EquipmentPane } from './settings/EquipmentPane'
import { PricingPane } from './settings/PricingPane'
import { PrintersPane } from './settings/PrintersPane'
import { SlicerEstimatesPane } from './settings/SlicerEstimatesPane'
import { RequestFormPane } from './settings/RequestFormPane'
import { SpoolmanPane } from './settings/SpoolmanPane'
import { BambuddyPane } from './settings/BambuddyPane'
import { OnlineStoresPane } from './settings/OnlineStoresPane'
import { ApiPane } from './settings/ApiPane'
import { StoragePane } from './settings/StoragePane'
import { UsersPane } from './settings/UsersPane'
import { WebhooksPane } from './settings/WebhooksPane'

export function SettingsPanes({
  me,
  section,
  workspaceName,
  workspaceCount,
}: {
  me: Identity
  section: SettingsSection
  workspaceName: string
  workspaceCount: number
}) {
  switch (section) {
    case 'board':
      return <BoardPane me={me} workspaceName={workspaceName} workspaceCount={workspaceCount} />
    case 'printers':
      return <PrintersPane />
    case 'equipment':
      return <EquipmentPane />
    case 'consumables':
      return <ConsumablesPane />
    case 'pricing':
      return <PricingPane />
    case 'slicer-estimates':
      return <SlicerEstimatesPane />
    case 'users':
      return <UsersPane me={me} />
    case 'request-form':
      return <RequestFormPane workspaceName={workspaceName} />
    case 'notifications':
      return <NotificationsPane workspaceName={workspaceName} />
    case 'email':
      return <EmailPane workspaceName={workspaceName} />
    case 'storage':
      return <StoragePane />
    case 'spoolman':
      return <SpoolmanPane />
    case 'bambuddy':
      return <BambuddyPane />
    case 'online-stores':
      return <OnlineStoresPane />
    case 'api':
      return <ApiPane />
    case 'webhooks':
      return <WebhooksPane />
  }
}
