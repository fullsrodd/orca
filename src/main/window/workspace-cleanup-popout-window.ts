import { nativeTheme, type BrowserWindow, type HandlerDetails, type WebContents } from 'electron'
import {
  WORKSPACE_CLEANUP_POPOUT_DEFAULT_HEIGHT,
  WORKSPACE_CLEANUP_POPOUT_DEFAULT_WIDTH,
  WORKSPACE_CLEANUP_POPOUT_FRAME_NAME
} from '../../shared/workspace-cleanup/workspace-cleanup-popout'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'

const MIN_WIDTH = 640
const MIN_HEIGHT = 420

// Why: the main renderer draws into this window through createPortal, so it is
// a plain same-origin document with no preload; one at a time, like a modal.
let workspaceCleanupPopoutWindow: BrowserWindow | null = null

export function getWorkspaceCleanupPopoutWindow(): BrowserWindow | null {
  return workspaceCleanupPopoutWindow && !workspaceCleanupPopoutWindow.isDestroyed()
    ? workspaceCleanupPopoutWindow
    : null
}

/** True for the preload-less pop-out, which needs Chromium's native edit commands. */
export function isWorkspaceCleanupPopoutWindow(window: BrowserWindow | null | undefined): boolean {
  return window != null && window === getWorkspaceCleanupPopoutWindow()
}

/**
 * Admits exactly one window.open shape from the main renderer: an about:blank
 * document under the fixed cleanup frame name. Everything else stays denied.
 */
export function resolveWorkspaceCleanupPopoutOpen(
  details: Pick<HandlerDetails, 'url' | 'frameName'>
): Electron.WindowOpenHandlerResponse | null {
  if (details.url !== 'about:blank' || details.frameName !== WORKSPACE_CLEANUP_POPOUT_FRAME_NAME) {
    return null
  }
  if (getWorkspaceCleanupPopoutWindow()) {
    // Why: the renderer reuses its live handle; a second open would blank that document.
    return { action: 'deny' }
  }
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: WORKSPACE_CLEANUP_POPOUT_DEFAULT_WIDTH,
      height: WORKSPACE_CLEANUP_POPOUT_DEFAULT_HEIGHT,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
      webPreferences: {
        // Why: the renderer reaches this document directly; the bridge stays main-window only.
        preload: undefined,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false
      }
    }
  }
}

/** Tracks the pop-out the main renderer opens and ties its lifetime to that renderer document. */
export function attachWorkspaceCleanupPopoutWindows(mainContents: WebContents): void {
  mainContents.on('did-create-window', (child, details) => {
    if (details.frameName !== WORKSPACE_CLEANUP_POPOUT_FRAME_NAME) {
      return
    }
    workspaceCleanupPopoutWindow = child
    installPrivilegedWindowNavigationPolicy(child.webContents)
    child.webContents.on('dom-ready', () => {
      if (!child.isDestroyed() && !mainContents.isDestroyed()) {
        child.webContents.setZoomLevel(mainContents.getZoomLevel())
      }
    })
    child.on('closed', () => {
      if (workspaceCleanupPopoutWindow === child) {
        workspaceCleanupPopoutWindow = null
      }
    })
    showWindowWithoutStealingFocus(child)
  })
  // Why: the portal content lives in the main renderer; a reload or close of it
  // would leave the pop-out as an empty shell.
  mainContents.on('did-start-navigation', (navigation) => {
    if (navigation.isMainFrame && !navigation.isSameDocument) {
      closeWorkspaceCleanupPopout()
    }
  })
  mainContents.on('destroyed', closeWorkspaceCleanupPopout)
}

/** Raise the pop-out for a user action in the main window; never during background launches. */
export function focusWorkspaceCleanupPopout(): boolean {
  const window = getWorkspaceCleanupPopoutWindow()
  if (!window) {
    return false
  }
  if (isBackgroundLaunch()) {
    return true
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.show()
  window.focus()
  return true
}

export function closeWorkspaceCleanupPopout(): void {
  const window = getWorkspaceCleanupPopoutWindow()
  if (window) {
    window.close()
  }
  workspaceCleanupPopoutWindow = null
}
