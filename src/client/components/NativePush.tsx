import { useEffect } from 'react'
import { useServerFn } from '@tanstack/react-start'
import { usePostHog } from '@posthog/react'
import { appPath } from '../../basePath'
import { registerPushDevice, switchWorkspace, unregisterPushDevice } from '../../server/fns'
import { supportsNative } from '../nativeBridge'
import { notificationOpen, refreshPush } from '../pushNotifications'
import { reloadAfterWorkspaceChange } from '../workspace'

/**
 * The signed-in page's side of push in the app: it binds this phone to the session again when the account asked for
 * notifications here, and opens the workspace a tapped notification names. Renders nothing.
 */
export function NativePush({ userId, workspaceId }: { userId: string; workspaceId: string | undefined }) {
  const posthog = usePostHog()
  const callRegister = useServerFn(registerPushDevice)
  const callUnregister = useServerFn(unregisterPushDevice)
  const callSwitch = useServerFn(switchWorkspace)

  useEffect(() => {
    void refreshPush(userId, callRegister, callUnregister).catch(() => undefined)
  }, [userId, callRegister, callUnregister])

  // Runs once per page load; the destination leaves the address bar straight away, so a reload never counts it twice. Only
  // the app opens a notice, always at its first page, so a link opened in a browser or on another page switches nothing.
  useEffect(() => {
    if (!supportsNative('push') || window.location.pathname !== appPath('/')) return
    const open = notificationOpen(window.location.search, workspaceId)
    if (!open) return
    window.history.replaceState(window.history.state, '', appPath('/'))
    if (open.kind === 'current') return void posthog.capture('print_ready_push_opened', { switched_workspace: false })
    // The server checks membership, so a workspace the person has since left stays closed and nothing is counted.
    void callSwitch({ data: { workspaceId: open.workspaceId } })
      .then(() => {
        posthog.capture('print_ready_push_opened', { switched_workspace: true })
        reloadAfterWorkspaceChange()
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the address the page opened at counts
  }, [])

  return null
}
