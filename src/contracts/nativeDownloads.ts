/**
 * What the shell tells the page about a download it runs itself. Kept out of `nativeBridge.ts`, whose every change makes a
 * new native runtime, since an app already installed can start sending this after an over-the-air update.
 */

/** The event the shell dispatches on `window` when a download failed, with `{ reason }` as its `detail`. */
export const NATIVE_DOWNLOAD_FAILED = 'stlquest-native-download-failed'

/**
 * Why no file came: the server stopped sending, it answered with an error, or anything else, such as no connection or no
 * free space.
 */
export const NATIVE_DOWNLOAD_FAILURES = ['stalled', 'refused', 'failed'] as const
export type NativeDownloadFailure = (typeof NATIVE_DOWNLOAD_FAILURES)[number]

/** The reason a failed download's event names, or null for anything this page does not know. */
export function parseNativeDownloadFailure(detail: unknown): NativeDownloadFailure | null {
  const reason = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).reason : undefined
  return NATIVE_DOWNLOAD_FAILURES.find((known) => known === reason) ?? null
}

/** The script the shell runs in the page to tell it a download failed; the shell itself has no telemetry. */
export function nativeDownloadFailedScript(reason: NativeDownloadFailure) {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(NATIVE_DOWNLOAD_FAILED)}, { detail: ${JSON.stringify({ reason })} })); true;`
}
