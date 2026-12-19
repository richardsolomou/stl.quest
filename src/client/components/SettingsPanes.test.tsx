import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPanes } from './SettingsPanes'

vi.mock('./settings/ApiPane', () => ({ ApiPane: () => <p>API pane</p> }))

describe('SettingsPanes', () => {
  it('opens the API pane for its section', () => {
    const me = { id: 'admin', email: 'admin@example.com', name: 'Ada', role: 'admin' as const }

    expect(renderToStaticMarkup(<SettingsPanes me={me} section="api" workspaceName="Home" workspaceCount={1} />)).toBe('<p>API pane</p>')
  })
})
