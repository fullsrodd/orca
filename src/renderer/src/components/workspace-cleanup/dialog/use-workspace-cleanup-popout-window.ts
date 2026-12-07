import { useCallback, useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { mirrorDocumentAppearance } from '@/lib/window/child-window-document-mirror'
import {
  WORKSPACE_CLEANUP_POPOUT_DEFAULT_HEIGHT,
  WORKSPACE_CLEANUP_POPOUT_DEFAULT_WIDTH,
  WORKSPACE_CLEANUP_POPOUT_FRAME_NAME
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-popout'

const CLOSED_POLL_MS = 500

export type WorkspaceCleanupPopoutWindow = {
  /** Mount point inside the child window's body; null while no pop-out is open. */
  container: HTMLElement | null
  openPopout: () => boolean
  focusPopout: () => void
  closePopout: () => void
}

type PopoutSession = {
  child: Window
  /** The about:blank document the portal lives in; a reload replaces it. */
  document: Document
  container: HTMLElement
  dispose: () => void
}

function preparePopoutDocument(child: Window): {
  container: HTMLElement
  dispose: () => void
} {
  const doc = child.document
  doc.title = translate('components.workspace.cleanup.review.title', 'Review workspaces')
  const stopMirror = mirrorDocumentAppearance(document, doc)
  doc.body.replaceChildren()
  const container = doc.createElement('div')
  container.className = 'flex flex-col overflow-hidden bg-background text-foreground'
  container.style.height = '100vh'
  doc.body.style.margin = '0'
  doc.body.appendChild(container)
  return {
    container,
    dispose: () => {
      stopMirror()
      container.remove()
    }
  }
}

/**
 * Owns the cleanup dialog's real OS window: a same-origin about:blank child the
 * main renderer draws into, so store, scans, and removal need no relay.
 */
export function useWorkspaceCleanupPopoutWindow(): WorkspaceCleanupPopoutWindow {
  const [session, setSession] = useState<PopoutSession | null>(null)
  const sessionRef = useRef<PopoutSession | null>(null)

  const teardown = useCallback((ended: PopoutSession) => {
    if (sessionRef.current !== ended) {
      return
    }
    sessionRef.current = null
    ended.dispose()
    setSession(null)
  }, [])

  const closePopout = useCallback(() => {
    const current = sessionRef.current
    if (!current) {
      return
    }
    teardown(current)
    if (!current.child.closed) {
      current.child.close()
    }
  }, [teardown])

  const focusPopout = useCallback(() => {
    const child = sessionRef.current?.child
    if (!child || child.closed) {
      return
    }
    // Only a user's click reaches here, so raising the window is theirs to ask for.
    child.focus()
  }, [])

  const openPopout = useCallback((): boolean => {
    const existing = sessionRef.current
    if (existing && !existing.child.closed) {
      focusPopout()
      return true
    }
    if (existing) {
      teardown(existing)
    }
    // A same-origin about:blank child the cleanup view is drawn into, not a web link.
    const child = window.open(
      'about:blank',
      WORKSPACE_CLEANUP_POPOUT_FRAME_NAME,
      `width=${WORKSPACE_CLEANUP_POPOUT_DEFAULT_WIDTH},height=${WORKSPACE_CLEANUP_POPOUT_DEFAULT_HEIGHT}`
    )
    if (!child) {
      return false
    }
    const prepared = preparePopoutDocument(child)
    const next: PopoutSession = { child, document: child.document, ...prepared }
    sessionRef.current = next
    setSession(next)
    return true
  }, [focusPopout, teardown])

  useEffect(() => {
    if (!session) {
      return
    }
    const { child } = session
    const endIfGone = (): void => {
      // Why: a reloaded about:blank has lost the portal, so it ends the pop-out too.
      const reloaded = !child.closed && child.document !== session.document
      if (reloaded) {
        child.close()
      }
      if (reloaded || child.closed) {
        teardown(session)
      }
    }
    const onChildPageHide = (): void => {
      window.setTimeout(endIfGone, 0)
    }
    child.addEventListener('pagehide', onChildPageHide)
    // Why: an OS close is not always observable through pagehide from the opener.
    const stopPolling = installWindowVisibilityInterval({
      run: endIfGone,
      intervalMs: CLOSED_POLL_MS
    })
    return () => {
      stopPolling()
      child.removeEventListener('pagehide', onChildPageHide)
    }
  }, [session, teardown])

  useEffect(() => {
    // Why: the child is only a projection of this document; never leave it orphaned.
    const onMainPageHide = (): void => closePopout()
    window.addEventListener('pagehide', onMainPageHide)
    return () => {
      window.removeEventListener('pagehide', onMainPageHide)
      closePopout()
    }
  }, [closePopout])

  return { container: session?.container ?? null, openPopout, focusPopout, closePopout }
}
