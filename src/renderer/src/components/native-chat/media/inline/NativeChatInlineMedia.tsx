// Orchimera: a video or PDF an agent links plays or previews in the transcript, read the way chat images are.
import { useContext, useEffect, useRef, useState } from 'react'
import { basename } from '@/lib/path'
import { useTranslate } from '@/i18n/use-translate'
import { chatImageAccess } from '@/lib/files/access/local-file-access'
import { readLocalImagePreview } from '@/components/editor/document-images/local-image-src-reader'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { resolveNativeChatFileLink } from '../../links/actions/native-chat-file-link'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  NativeChatMarkdownImageOwnerContext,
  nativeChatImageFileLinkContext
} from '../images/native-chat-markdown-image-owner'
import type { NativeChatInlineMediaKind } from './native-chat-inline-media-kind'

const PDF_WIDTH = 240

// Kept out of the component so React Compiler can compile it; pdf.js loads only when a PDF shows.
function loadPdfFirstPageDrawer() {
  return import('./native-chat-pdf-first-page').then((module) => module.drawPdfFirstPage)
}

type Loaded = { url: string; size?: number } | { base64: string } | 'failed' | null

export function NativeChatInlineMedia({
  kind,
  pathText,
  alt
}: {
  kind: NativeChatInlineMediaKind
  pathText: string
  alt?: string
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const onLinkClick = useNativeChatLinkClick()
  const href = createNativeChatFileHref(pathText, 'literal')
  const absolutePath = resolveNativeChatFileLink(
    href,
    nativeChatImageFileLinkContext(owner)
  )?.absolutePath
  const runtimeContext = owner?.runtimeContext ?? null
  const [loaded, setLoaded] = useState<Loaded>(null)
  useEffect(() => {
    if (!absolutePath) {
      setLoaded('failed')
      return
    }
    let cancelled = false
    void readLocalImagePreview(
      absolutePath,
      runtimeContext?.connectionId,
      runtimeContext ?? undefined,
      chatImageAccess()
    )
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.mediaUrl) {
          setLoaded({ url: result.mediaUrl, size: result.size })
        } else if (kind === 'pdf' && result.isBinary && result.content) {
          setLoaded({ base64: result.content })
        } else {
          setLoaded('failed')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded('failed')
        }
      })
    return () => {
      cancelled = true
    }
  }, [absolutePath, kind, runtimeContext])

  const name = alt?.trim() || basename(pathText)
  const caption = (
    <a
      href={href}
      className="text-xs text-muted-foreground underline-offset-2 hover:underline"
      onClick={(event) => onLinkClick?.(event, href)}
    >
      {name}
    </a>
  )
  if (loaded === 'failed') {
    return (
      <span className="my-2 block text-xs text-muted-foreground">
        {t('nativeChat.inlineMedia.unavailable', 'Unable to show this file here.')} {caption}
      </span>
    )
  }
  return (
    <span className="my-3 block" data-native-chat-inline-media={kind}>
      {kind === 'video' ? (
        loaded && 'url' in loaded ? (
          <video
            src={loaded.url}
            controls
            preload="metadata"
            aria-label={name}
            className="block max-h-80 max-w-full rounded-md border border-border"
          />
        ) : (
          <span className="block h-24" />
        )
      ) : (
        <NativeChatInlinePdf source={loaded} name={name} href={href} />
      )}
      <span className="mt-1 block">{caption}</span>
    </span>
  )
}

function NativeChatInlinePdf({
  source,
  name,
  href
}: {
  source: Exclude<Loaded, 'failed'>
  name: string
  href: string
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const onLinkClick = useNativeChatLinkClick()
  const [pages, setPages] = useState<number | null>(null)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !source) {
      return
    }
    let dispose: (() => void) | null = null
    let cancelled = false
    void loadPdfFirstPageDrawer().then((drawPdfFirstPage) => {
      if (cancelled) {
        return
      }
      const pdfSource = 'url' in source ? { url: source.url, length: source.size } : source
      const drawing = drawPdfFirstPage(canvas, pdfSource, PDF_WIDTH)
      dispose = drawing.dispose
      drawing.done.then(
        (count) => !cancelled && setPages(count),
        () => {}
      )
    })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [source])
  return (
    <a
      href={href}
      aria-label={name}
      onClick={(event) => onLinkClick?.(event, href)}
      className="inline-block rounded-md border border-border bg-background"
      data-pdf-pages={pages ?? undefined}
    >
      <canvas ref={canvasRef} className="block rounded-md" style={{ width: PDF_WIDTH }} />
    </a>
  )
}
