import { Directory, File, Paths } from 'expo-file-system'
import { Share } from 'react-native'
import type { NativeDownloadFailure } from '../../src/contracts/nativeDownloads.ts'

/** How long a download that began may bring no more data before it counts as stalled; iOS alone would wait a minute. */
const STALL_SECONDS = 30

/** A download that brought no file, and why. */
export class DownloadFailed extends Error {
  constructor(readonly reason: NativeDownloadFailure) {
    super(`Download ${reason}`)
  }
}

async function download(url: string, directory: Directory) {
  const watchdog = new AbortController()
  // Unset until the first data arrives: the server may build a large file for a while first, which iOS's own limit covers.
  let silentSeconds: number | undefined
  // Counting seconds the app runs, not time passed, so coming back from the background never counts as a stall.
  const tick = setInterval(() => {
    if (silentSeconds === undefined) return
    silentSeconds += 1
    if (silentSeconds >= STALL_SECONDS) watchdog.abort()
  }, 1000)
  try {
    directory.create({ intermediates: true })
    return await File.downloadFileAsync(url, directory, { signal: watchdog.signal, onProgress: () => (silentSeconds = 0) })
  } catch (error) {
    if (watchdog.signal.aborted) throw new DownloadFailed('stalled')
    // expo-file-system names a status that is not 2xx only in its message.
    throw new DownloadFailed(/response has status \d/.test(String(error)) ? 'refused' : 'failed')
  } finally {
    clearInterval(tick)
  }
}

/**
 * Downloads a file of the app and offers it in the share sheet, where the user saves it to Files or opens it in another
 * app. iOS's web view drops a download it is not given a handler for. The download uses the web view's session, which
 * react-native-webview copies into the shared cookie store, so pass only `nativeDownloadUrl`'s answer. Each download gets
 * its own folder, which goes once the sheet closes, so the server's file name is kept and two files never collide. Throws a
 * `DownloadFailed` when no file came, and any other error when only the sheet failed.
 */
export async function shareDownload(url: string) {
  const directory = new Directory(Paths.cache, 'downloads', `${Date.now()}`)
  try {
    const file = await download(url, directory)
    await Share.share({ url: file.uri })
  } finally {
    if (directory.exists) directory.delete()
  }
}

/** What the person reads when a download brings no file. */
export const DOWNLOAD_FAILURES: Record<NativeDownloadFailure, { title: string; message: string }> = {
  stalled: { title: 'Download stopped', message: 'The file stopped arriving. Check your connection and try again.' },
  refused: {
    title: 'Could not download',
    message: 'STL Quest could not send this file. It may have been removed, or you may need to sign in again.',
  },
  failed: { title: 'Could not download', message: 'The file could not be saved. Check your connection and free space, then try again.' },
}
