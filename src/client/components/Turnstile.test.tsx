// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TURNSTILE_SCRIPT_URL } from '../../core/requestForm'
import { PublicRequestForm } from './PublicRequestForm'

vi.mock('@tanstack/react-start', () => ({ useServerFn: (fn: unknown) => fn }))
vi.mock('../../server/fns', () => ({ submitPublicRequest: vi.fn() }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Its own file: the widget script loads once per page, so a failed load stays failed for every later form in the module.
it('tells the visitor to reload when the check’s script fails to load', async () => {
  const scripts: HTMLScriptElement[] = []
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    scripts.push(...nodes.filter((node): node is HTMLScriptElement => node instanceof HTMLScriptElement))
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PublicRequestForm
          workspaceSlug="shop-farm"
          form={{
            workspaceName: 'Shop farm',
            formToken: 'token',
            printTypes: ['filament'],
            showPrices: false,
            captchaSiteKey: 'site-key',
            materials: [],
            priceNote: '',
            accentColor: '',
          }}
        />
      </QueryClientProvider>,
    ),
  )
  expect(scripts.map((script) => script.src)).toEqual([TURNSTILE_SCRIPT_URL])

  await act(async () => scripts[0].onerror?.(new Event('error')))

  expect(container.textContent).toContain('The check could not load. Reload the page and try again.')
  await act(async () => root.unmount())
  container.remove()
})
