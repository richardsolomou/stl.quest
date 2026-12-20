import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PublicRequestFormView } from '../queries'
import { PublicRequestForm } from './PublicRequestForm'

const form: PublicRequestFormView = {
  workspaceName: 'Shop farm',
  formToken: 'token',
  printTypes: ['filament'],
  showPrices: true,
  captchaSiteKey: null,
  materials: [],
  priceNote: '',
  accentColor: '',
}

const render = (view: Partial<PublicRequestFormView>) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <PublicRequestForm workspaceSlug="shop-farm" form={{ ...form, ...view }} />
    </QueryClientProvider>,
  )

describe('PublicRequestForm', () => {
  it("colours the form's buttons, focus rings and choices in the workspace's accent, with text that reads on it", () => {
    expect(render({ accentColor: '#1f5fd1' })).toContain('style="--primary:#1f5fd1;--primary-foreground:#ffffff;--ring:#1f5fd1"')
    expect(render({ accentColor: '#f5d76e' })).toContain('--primary-foreground:#17181a')
    expect(render({})).toMatch(/^<div><div class=/)
  })

  it("shows the workspace's logo beside its name, and no image without one", () => {
    expect(render({ logo: 'data:image/png;base64,iVBORw0KGgo=' })).toMatch(
      /<img src="data:image\/png;base64,iVBORw0KGgo="[^>]*>.*Shop farm/,
    )
    expect(render({})).not.toContain('<img')
  })
})
