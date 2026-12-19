import { Directory, File, Paths } from 'expo-file-system'
import { Share } from 'react-native'

/**
 * Downloads a file of the app and offers it in the share sheet, where the user saves it to Files or opens it in another
 * app. iOS's web view drops a download it is not given a handler for. The download uses the web view's session, which
 * react-native-webview copies into the shared cookie store, so pass only `nativeDownloadUrl`'s answer. Each download gets
 * its own folder, which goes once the sheet closes, so the server's file name is kept and two files never collide.
 */
export async function shareDownload(url: string) {
  const directory = new Directory(Paths.cache, 'downloads', `${Date.now()}`)
  directory.create({ intermediates: true })
  try {
    const file = await File.downloadFileAsync(url, directory)
    await Share.share({ url: file.uri })
  } finally {
    directory.delete()
  }
}
