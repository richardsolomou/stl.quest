import { Badge } from '@/components/ui/badge'
import { ProtectedEmail } from './ProtectedEmail'
import { UserAvatar } from './UserAvatar'
import { RoleResetBadge } from './WorkspaceRoleBadges'

export function UserSummary({
  user,
  role,
  needsRoleReset = false,
}: {
  user: { name: string; email: string; image?: string }
  role: string
  needsRoleReset?: boolean
}) {
  return (
    <div className="ph-no-capture flex min-w-0 items-center gap-3 rounded-lg border p-3">
      <UserAvatar name={user.name} image={user.image} />
      <div className="min-w-0">
        <p className="font-medium">{user.name}</p>
        <ProtectedEmail email={user.email} className="block text-sm text-muted-foreground" />
      </div>
      <span className="ml-auto flex flex-col items-end gap-1">
        <Badge variant="secondary">{role}</Badge>
        {needsRoleReset && <RoleResetBadge />}
      </span>
    </div>
  )
}
