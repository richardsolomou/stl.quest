import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { API_TOKEN_SCOPES, MAX_API_TOKEN_NAME_LENGTH, type ApiToken, type ApiTokenScope } from '../../../core/apiTokens'
import { createApiToken, revokeApiToken } from '../../../server/fns'
import { useI18n } from '../../i18n'
import { apiTokensQuery, type ApiTokensView } from '../../queries'
import { invalidateQueries } from '../../queryState'
import { REPOSITORY_URL } from '../../sourceCode'
import { useWorkspaceSlug } from '../../workspace'
import { ConfirmDialog } from '../ConfirmDialog'
import { CopyableValue } from '../CopyableValue'
import { DialogProblem } from '../DialogProblem'
import { DialogShell } from '../DialogShell'
import { QueryState } from '../QueryState'
import { noticeDetail } from '../SettingNotice'
import { PageHeader, SettingsPage, SettingsSection } from './SettingsLayout'

const DOCS_URL = `${REPOSITORY_URL}/blob/main/docs/api.md`

export function ApiPane() {
  const workspaceSlug = useWorkspaceSlug()
  const query = useQuery(apiTokensQuery(workspaceSlug))
  const copy = useI18n().t.settings.api
  const [creating, setCreating] = useState(false)
  return (
    <SettingsPage>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button type="button" size="sm" disabled={!query.data} onClick={() => setCreating(true)}>
            {copy.create.open}
          </Button>
        }
      />
      {query.data ? (
        <ApiSettings workspaceSlug={workspaceSlug} view={query.data} />
      ) : (
        <QueryState
          loading={query.isPending}
          error={query.error}
          loadingLabel={copy.loading}
          errorTitle={copy.loadError}
          onRetry={() => void query.refetch()}
        />
      )}
      {creating && <CreateTokenDialog workspaceSlug={workspaceSlug} onDone={() => setCreating(false)} />}
    </SettingsPage>
  )
}

function ApiSettings({ workspaceSlug, view }: { workspaceSlug: string; view: ApiTokensView }) {
  const copy = useI18n().t.settings.api
  // The dialog keeps the last token while it animates closed, so its title never flashes an empty name.
  const [revoking, setRevoking] = useState<ApiToken>()
  const [confirming, setConfirming] = useState(false)
  const queryClient = useQueryClient()
  const revoke = useMutation({
    mutationFn: useServerFn(revokeApiToken),
    onSuccess: async () => {
      setConfirming(false)
      await invalidateQueries(queryClient, 'apiTokens')
    },
  })
  return (
    <>
      <SettingsSection title={copy.tokens.title} description={copy.tokens.description}>
        {view.tokens.length ? (
          <ItemGroup data-api-tokens>
            {view.tokens.map((token) => (
              <TokenItem
                key={token.id}
                token={token}
                onRevoke={() => {
                  setRevoking(token)
                  setConfirming(true)
                }}
              />
            ))}
          </ItemGroup>
        ) : (
          <p className="text-sm text-muted-foreground">{copy.tokens.empty}</p>
        )}
      </SettingsSection>
      <SettingsSection title={copy.endpoint.title} description={copy.endpoint.description}>
        <div className="grid gap-4">
          <CopyableValue label={copy.endpoint.url} value={view.apiUrl} />
          <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-sm underline underline-offset-2">
            {copy.endpoint.docs}
          </a>
        </div>
      </SettingsSection>
      <ConfirmDialog
        open={confirming}
        title={copy.revoke.title(revoking?.name ?? '')}
        description={copy.revoke.description}
        confirmLabel={copy.revoke.confirm}
        destructive
        pending={revoke.isPending}
        problem={revoke.error ? { title: copy.revoke.error, hint: '', error: noticeDetail(revoke.error) ?? copy.revoke.error } : undefined}
        onConfirm={() => revoking && revoke.mutate({ data: { workspaceSlug, id: revoking.id } })}
        onCancel={() => {
          revoke.reset()
          setConfirming(false)
        }}
      />
    </>
  )
}

function TokenItem({ token, onRevoke }: { token: ApiToken; onRevoke: () => void }) {
  const { t, locale } = useI18n()
  const copy = t.settings.api.tokens
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <Item variant="outline">
      <ItemContent className="min-w-48">
        <ItemTitle className="[overflow-wrap:anywhere]">{token.name}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {copy.created(token.createdBy.name, date.format(token.createdAt))} ·{' '}
          {token.lastUsedAt === undefined ? copy.neverUsed : copy.lastUsed(date.format(token.lastUsedAt))}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant={token.scope === 'write' ? 'outline' : 'secondary'}>{copy.scopes[token.scope]}</Badge>
        <Button type="button" variant="outline" size="sm" onClick={onRevoke}>
          {copy.revoke}
        </Button>
      </ItemActions>
    </Item>
  )
}

function CreateTokenDialog({ workspaceSlug, onDone }: { workspaceSlug: string; onDone: () => void }) {
  const { t } = useI18n()
  const copy = t.settings.api.create
  const [token, setToken] = useState<string>()
  const queryClient = useQueryClient()
  const callCreate = useServerFn(createApiToken)
  const mutation = useMutation({
    mutationFn: callCreate,
    onSuccess: async (created) => {
      setToken(created.token)
      await invalidateQueries(queryClient, 'apiTokens')
    },
  })
  const scopeOptions = API_TOKEN_SCOPES.map((scope) => ({ value: scope, label: t.settings.api.tokens.scopes[scope] }))
  const form = useForm({
    defaultValues: { name: '', scope: 'read' as ApiTokenScope },
    onSubmit: ({ value }) => mutation.mutateAsync({ data: { workspaceSlug, name: value.name, scope: value.scope } }).catch(() => undefined),
  })

  if (token) {
    return (
      <DialogShell title={copy.createdTitle} onClose={onDone}>
        {/* Session replay records none of the secret, whatever its text masking. */}
        <div className="ph-no-capture">
          <CopyableValue label={copy.token} value={token} description={copy.tokenHint} />
        </div>
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={onDone}>
            {t.common.done}
          </Button>
        </div>
      </DialogShell>
    )
  }

  return (
    // Closing while the token is created would lose its secret, which only this response carries.
    <DialogShell title={copy.title} description={copy.description} onClose={onDone} preventClose={mutation.isPending}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void form.handleSubmit()
        }}
        className="flex flex-col gap-3"
      >
        <form.Field name="name">
          {(field) => (
            <Field>
              <FieldLabel htmlFor="api-token-name">{copy.nameLabel}</FieldLabel>
              <Input
                id="api-token-name"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                maxLength={MAX_API_TOKEN_NAME_LENGTH}
                placeholder={copy.namePlaceholder}
                required
              />
            </Field>
          )}
        </form.Field>
        <form.Field name="scope">
          {(field) => (
            <Field>
              <FieldLabel htmlFor="api-token-scope">{copy.scopeLabel}</FieldLabel>
              <Select items={scopeOptions} value={field.state.value} onValueChange={(value) => field.handleChange(value as ApiTokenScope)}>
                <SelectTrigger className="w-full" id="api-token-scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {scopeOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>{copy.scopeHint}</FieldDescription>
            </Field>
          )}
        </form.Field>
        <DialogProblem title={copy.error} hint="" error={mutation.error ? (noticeDetail(mutation.error) ?? copy.error) : undefined} />
        <form.Subscribe selector={(state) => [state.isSubmitting, state.values.name.trim() === ''] as const}>
          {([busy, unnamed]) => (
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={onDone}>
                {t.common.cancel}
              </Button>
              <Button type="submit" disabled={busy || unnamed}>
                {busy && <Spinner />}
                {copy.submit}
              </Button>
            </div>
          )}
        </form.Subscribe>
      </form>
    </DialogShell>
  )
}
