import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPanes } from './SettingsPanes'

vi.mock('./settings/ApiPane', () => ({ ApiPane: () => <p>API pane</p> }))
vi.mock('./settings/WebhooksPane', () => ({ WebhooksPane: () => <p>Webhooks pane</p> }))

describe('SettingsPanes', () => {
  const me = { id: 'admin', email: 'admin@example.com', name: 'Ada', role: 'admin' as const }

  it('opens the API pane for its section', () => {
    expect(renderToStaticMarkup(<SettingsPanes me={me} section="api" workspaceName="Home" workspaceCount={1} />)).toBe('<p>API pane</p>')
  })

  it('opens the webhooks pane for its section', () => {
    expect(renderToStaticMarkup(<SettingsPanes me={me} section="webhooks" workspaceName="Home" workspaceCount={1} />)).toBe(
      '<p>Webhooks pane</p>',
    )
  })
})
