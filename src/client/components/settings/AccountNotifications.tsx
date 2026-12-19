import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'
import { notificationKinds } from '../../../core/notifications'
import { registerPushDevice, unregisterPushDevice, updateNotificationPreference } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { supportsNative } from '../../nativeBridge'
import { disablePush, enablePush, pushOptedIn } from '../../pushNotifications'
import { notificationPreferencesQuery, sessionQuery } from '../../queries'
import { QueryState } from '../QueryState'
import { SettingNotice, errorNotice } from '../SettingNotice'
import { SettingsSection } from './SettingsLayout'

export function AccountNotifications({
  workspaceSlug,
  workspaceName,
  emailConfigured,
}: {
  workspaceSlug: string
  workspaceName: string
  emailConfigured: boolean
}) {
  const { t } = useI18n()
  const copy = t.account.notifications
  const query = useQuery(notificationPreferencesQuery(workspaceSlug))
  const callUpdate = useServerFn(updateNotificationPreference)
  const queryClient = useQueryClient()
  // The switch reports the saved state, so only a failure needs a notice.
  const mutation = useMutation({
    mutationFn: callUpdate,
    onSuccess: (preferences) => queryClient.setQueryData(notificationPreferencesQuery(workspaceSlug).queryKey, preferences),
  })
  const preferences = query.data
  return (
    <SettingsSection title={copy.title} description={emailConfigured ? copy.description(workspaceName) : copy.notConfigured(workspaceName)}>
      {!preferences ? (
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadFailed}
          onRetry={() => void query.refetch()}
        />
      ) : (
        notificationKinds.map((kind) => (
          <Field key={kind.id} orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={`notification-${kind.id}`}>{copy.kinds[kind.id].name}</FieldLabel>
              <FieldDescription>{copy.kinds[kind.id].description}</FieldDescription>
            </FieldContent>
            <Switch
              id={`notification-${kind.id}`}
              checked={preferences[kind.id]}
              disabled={mutation.isPending}
              onCheckedChange={(enabled) => mutation.mutate({ data: { workspaceSlug, kind: kind.id, enabled } })}
            />
          </Field>
        ))
      )}
      <PushOnThisPhone workspaceSlug={workspaceSlug} />
      {mutation.error && <SettingNotice notice={errorNotice(copy.saveFailedTitle, copy.saveFailedHint, mutation.error)} />}
    </SettingsSection>
  )
}

/** The switch for this phone, shown only inside an app that can show notifications, so a browser never sees it. */
function PushOnThisPhone({ workspaceSlug }: { workspaceSlug: string }) {
  const { t } = useI18n()
  const copy = t.account.notifications.push
  const userId = useSuspenseQuery(sessionQuery(workspaceSlug)).data.identity?.id
  // The page renders on the server first, which cannot know about the app, so the switch appears after hydration.
  const [available, setAvailable] = useState(false)
  const [optedIn, setOptedIn] = useState(false)
  useEffect(() => {
    setAvailable(supportsNative('push'))
    if (userId) setOptedIn(pushOptedIn(userId))
  }, [userId])
  const callRegister = useServerFn(registerPushDevice)
  const callUnregister = useServerFn(unregisterPushDevice)
  const mutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (!userId) return undefined
      if (!enabled) {
        await disablePush(userId, callUnregister)
        return undefined
      }
      return (await enablePush(userId, callRegister))?.status ?? 'unavailable'
    },
    onSettled: () => userId && setOptedIn(pushOptedIn(userId)),
  })
  if (!available || !userId) return null
  const refusal = mutation.data === 'denied' ? copy.denied : mutation.data === 'unavailable' ? copy.unavailable : undefined
  return (
    <>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="notification-push">{copy.name}</FieldLabel>
          <FieldDescription>{refusal ?? copy.description}</FieldDescription>
        </FieldContent>
        <Switch
          id="notification-push"
          checked={optedIn}
          disabled={mutation.isPending}
          onCheckedChange={(enabled) => mutation.mutate(enabled)}
        />
      </Field>
      {mutation.error && <SettingNotice notice={errorNotice(copy.failedTitle, copy.failedHint, mutation.error)} />}
    </>
  )
}
