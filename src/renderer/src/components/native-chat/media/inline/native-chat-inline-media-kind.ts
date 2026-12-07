// Orchimera: a linked video or PDF shows in the transcript like a linked image does.
import { filePreviewForPath } from '../../../../../../shared/file-preview/file-preview-kind'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'

export type NativeChatInlineMediaKind = 'video' | 'pdf'

/** Images, videos and PDFs a linked path previews below its paragraph. */
export function isNativeChatInlinePreviewPath(pathText: string): boolean {
  const kind = filePreviewForPath(pathText)?.kind
  return kind === 'image' || kind === 'video' || kind === 'pdf'
}

/** The non-image media a chat image source names, or null for images and web URLs. */
export function nativeChatInlineMediaKind(
  src: string | undefined
): { kind: NativeChatInlineMediaKind; pathText: string } | null {
  const route = routeNativeChatHref(src)
  if (route.kind !== 'file') {
    return null
  }
  const kind = filePreviewForPath(route.pathText)?.kind
  return kind === 'video' || kind === 'pdf' ? { kind, pathText: route.pathText } : null
}
