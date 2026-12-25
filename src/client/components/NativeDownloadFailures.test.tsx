// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { nativeDownloadFailedScript } from '../../contracts/nativeDownloads'
import { NativeDownloadFailures } from './NativeDownloadFailures'

const { posthog } = vi.hoisted(() => ({ posthog: { capture: vi.fn() } }))

vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('counts a failed download by the reason the shell gives, and nothing it does not know', async () => {
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<NativeDownloadFailures />))

  window.eval(nativeDownloadFailedScript('stalled'))
  window.eval(nativeDownloadFailedScript('a file name' as 'failed'))
  await act(async () => root.unmount())
  window.eval(nativeDownloadFailedScript('failed'))

  expect(posthog.capture.mock.calls).toEqual([['app_download_failed', { reason: 'stalled' }]])
})
