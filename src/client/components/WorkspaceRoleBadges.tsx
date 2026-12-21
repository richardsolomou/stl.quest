import { TriangleAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { isWorkspaceRole, shownWorkspaceRole } from '../../core/workspaces'
import { useI18n } from '../i18n'

/** Marks a stored role this release does not know: it grants only member access until someone picks a role again. */
export function RoleResetBadge({ className }: { className?: string }) {
  const { t } = useI18n()
  return (
    <Badge variant="outline" className={className}>
      <TriangleAlert />
      {t.settings.members.table.needsReset}
    </Badge>
  )
}

/** A stored workspace role as the role it acts as, with the reset marker when this release does not know it. */
export function WorkspaceRoleBadges({ role, className }: { role: string; className?: string }) {
  const { t } = useI18n()
  return (
    <span className={cn('flex flex-wrap items-center gap-1', className)}>
      <Badge variant="secondary">{t.settings.members.roles[shownWorkspaceRole(role)]}</Badge>
      {!isWorkspaceRole(role) && <RoleResetBadge />}
    </span>
  )
}
