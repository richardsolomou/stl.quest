// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appStoreUrl, googlePlayUrl } from '../../contracts/appLinks'
import { AppStrip } from './AppStrip'
import { StoreBadges } from './StoreBadges'

const { posthog } = vi.hoisted(() => ({ posthog: { capture: vi.fn() } }))
vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const beta = { group: 'https://groups.google.com/g/testers/about', optIn: 'https://play.google.com/apps/testing/quest.stl' }

let root: Root | undefined
let host: HTMLElement

async function render(node: React.ReactNode) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root?.render(node))
}

async function click(element: Element | null | undefined) {
  if (!element) throw new Error('nothing to click')
  await act(async () => (element as HTMLElement).click())
}

const byText = (text: string) => [...document.querySelectorAll('button, a')].find((element) => element.textContent?.trim() === text)

afterEach(async () => {
  await act(async () => root?.unmount())
  document.body.replaceChildren()
  localStorage.clear()
  posthog.capture.mockClear()
})

describe('StoreBadges', () => {
  it('links the App Store and leaves Google Play out while the closed test has no group to join', async () => {
    await render(<StoreBadges location="board" beta={null} />)

    const appStore = host.querySelector('a')
    expect(appStore?.getAttribute('href')).toBe(appStoreUrl)
    expect(appStore?.querySelector('img')?.getAttribute('alt')).toBe('Download on the App Store')
    expect(host.querySelector('[aria-label="Get it on Google Play"]')).toBeNull()

    await click(appStore)
    expect(posthog.capture).toHaveBeenCalledWith('app_link_opened', { destination: 'app_store', location: 'board' })
  })

  it('walks a visitor through joining the Android beta one step at a time', async () => {
    await render(<StoreBadges location="landing_hero" beta={beta} />)

    await click(host.querySelector('[aria-label="Get it on Google Play"]'))
    expect(posthog.capture).toHaveBeenCalledWith('app_link_opened', { destination: 'google_play_beta', location: 'landing_hero' })
    const steps = () => [...document.querySelectorAll('[role="dialog"] li')]
    expect(steps().map((step) => step.getAttribute('data-state'))).toEqual(['current', 'next', 'next'])
    expect(steps().map((step) => step.querySelector('a')?.getAttribute('href'))).toEqual([beta.group, beta.optIn, googlePlayUrl])

    await click(byText('Open group'))
    expect(steps().map((step) => step.getAttribute('data-state'))).toEqual(['done', 'current', 'next'])
    expect(steps()[0].textContent).toContain('(Done)')
  })
})

describe('AppStrip', () => {
  it('stays hidden in this browser once dismissed', async () => {
    await render(<AppStrip />)
    expect(host.textContent).toContain('STL Quest is also an app for your phone')

    await click(byText('Not now'))
    expect(host.textContent).toBe('')
    expect(localStorage.getItem('stlquest:app-strip-dismissed')).toBe('true')

    await act(async () => root?.unmount())
    await render(<AppStrip />)
    expect(host.textContent).toBe('')
  })

  it('still shows, and still dismisses, where the browser blocks storage', async () => {
    const blocked = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    }
    vi.spyOn(localStorage, 'getItem').mockImplementation(blocked)
    vi.spyOn(localStorage, 'setItem').mockImplementation(blocked)
    vi.resetModules()
    const { AppStrip: FreshStrip } = await import('./AppStrip')
    try {
      await render(<FreshStrip />)
      expect(host.textContent).toContain('STL Quest is also an app for your phone')

      await click(byText('Not now'))
      expect(host.textContent).toBe('')
    } finally {
      vi.restoreAllMocks()
    }
  })
})
