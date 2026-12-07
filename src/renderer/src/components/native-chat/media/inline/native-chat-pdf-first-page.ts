// Orchimera: draws a PDF's first page for the transcript; loaded on demand so chats without PDFs skip pdf.js.
import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { createPdfDocumentLoader } from '@/components/editor/pdf/pdf-document-loader'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

/** Renders page 1 into the canvas at the given CSS width; resolves the page count. */
export function drawPdfFirstPage(
  canvas: HTMLCanvasElement,
  source: { base64: string } | { url: string; length?: number },
  cssWidth: number
): { done: Promise<number>; dispose: () => void } {
  let settle: (pages: number) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const done = new Promise<number>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  const loader = createPdfDocumentLoader({
    display: (doc) => {
      let task: { cancel: () => void } | null = null
      void doc
        .getPage(1)
        .then((page) => {
          const unscaled = page.getViewport({ scale: 1 })
          const ratio = window.devicePixelRatio || 1
          const viewport = page.getViewport({ scale: (cssWidth / unscaled.width) * ratio })
          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          canvas.style.width = `${cssWidth}px`
          canvas.style.height = `${Math.floor(viewport.height / ratio)}px`
          const render = page.render({ canvas, viewport })
          task = render
          return render.promise
        })
        .then(() => settle(doc.numPages), fail)
      return () => task?.cancel()
    },
    onError: (message) => {
      if (message) {
        fail(new Error(message))
      }
    }
  })
  loader.load(source)
  return { done, dispose: () => loader.dispose() }
}
