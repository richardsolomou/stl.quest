// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeUserAgent, type NativeCapability } from '../../contracts/nativeBridge'
import type { PublicPrintRequest } from '../../core/types'
import { RequestDownloadButton } from './RequestDownloadButton'

const { posthog } = vi.hoisted(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  return { posthog: { capture: vi.fn() } }
})
vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
vi.mock('../../server/fns', () => ({}))
vi.mock('../printerSlicer', () => ({ usePrinterSlicer: () => undefined, slicerFileUrl: (path: string) => path }))

const browserAgent = navigator.userAgent
const request = { id: 'abc', updatedAt: 1700, printType: 'resin' } as PublicPrintRequest

afterEach(() => {
  vi.restoreAllMocks()
  delete window.ReactNativeWebView
})

/** Clicks the download in a shell with `capabilities`, and says what the shell was asked and whether the link still opens. */
async function clickDownload(capabilities: NativeCapability[]) {
  const posted: unknown[] = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    `${browserAgent} ${nativeUserAgent({ version: '1.0.0', platform: 'ios', capabilities })}`,
  )
  window.ReactNativeWebView = { postMessage: (sent) => posted.push(JSON.parse(sent)) }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  await act(async () => root.render(<RequestDownloadButton request={request} isAdmin={false} />))
  let opens = false
  const last = (event: Event) => {
    opens = !event.defaultPrevented
    event.preventDefault()
  }
  document.addEventListener('click', last)
  await act(async () => container.querySelector('a')?.click())
  document.removeEventListener('click', last)
  await act(async () => root.unmount())
  container.remove()
  return { posted, opens }
}

it('has a shell that downloads files itself fetch the file, instead of opening it too', async () => {
  const url = new URL('/api/files/abc?v=1700', window.location.href).href
  expect(await clickDownload(['download'])).toEqual({ posted: [{ type: 'download', url }], opens: false })
})

it('opens the file in a shell from before downloads', async () => {
  expect(await clickDownload(['push'])).toEqual({ posted: [], opens: true })
})
