import { stat } from 'node:fs/promises'
import {
  filePreviewExtension,
  filePreviewForPath
} from '../../../../shared/file-preview/file-preview-kind'
import {
  openLocalRegularFile,
  readImageFileSignature
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'

/** Chat draws images, videos and PDFs inline; Telegram's `.jpg` links lead to extensionless files, so those count by their bytes. */
export async function isChatImageTarget(filePath: string): Promise<boolean> {
  const kind = filePreviewForPath(filePath)?.kind
  if (kind === 'image') {
    return true
  }
  if (kind === 'video' || kind === 'pdf') {
    // Orchimera: only a regular file; a device or folder named `.mp4` is not media.
    return (await stat(windowsFsPath(filePath))).isFile()
  }
  if (filePreviewExtension(filePath) !== '') {
    return false
  }
  // Devices are extensionless, and opening one (a serial port) can act on it.
  if (!(await stat(windowsFsPath(filePath))).isFile()) {
    return false
  }
  const { handle } = await openLocalRegularFile(filePath)
  try {
    return (await readImageFileSignature(handle)) !== null
  } finally {
    await handle.close()
  }
}
