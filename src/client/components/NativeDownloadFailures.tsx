import { useEffect } from 'react'
import { usePostHog } from '@posthog/react'
import { NATIVE_DOWNLOAD_FAILED, parseNativeDownloadFailure } from '../../contracts/nativeDownloads'

/** Counts the downloads the app shell could not finish, which the shell tells the page about. Renders nothing. */
export function NativeDownloadFailures() {
  const posthog = usePostHog()
  useEffect(() => {
    const listener = (event: Event) => {
      const reason = parseNativeDownloadFailure((event as CustomEvent<unknown>).detail)
      if (reason) posthog.capture('app_download_failed', { reason })
    }
    window.addEventListener(NATIVE_DOWNLOAD_FAILED, listener)
    return () => window.removeEventListener(NATIVE_DOWNLOAD_FAILED, listener)
  }, [posthog])
  return null
}
