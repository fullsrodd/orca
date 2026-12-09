import { app, BrowserWindow, globalShortcut, nativeTheme, screen } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import { isBackgroundLaunch } from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'

const WIDTH = 680
const MIN_HEIGHT = 76
const MAX_HEIGHT = 560
let window: BrowserWindow | null = null
let registered = false

function createWindow(): BrowserWindow {
  const quickAsk = new BrowserWindow({
    width: WIDTH,
    height: MIN_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    transparent: true,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#00000000',
    title: 'dot',
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      partition: 'orchimera-dot-quick-ask',
      webviewTag: false,
      enablePreferredSizeMode: true
    }
  })
  installPrivilegedWindowNavigationPolicy(quickAsk.webContents)
  quickAsk.webContents.session.setPermissionRequestHandler((contents, permission, callback) =>
    callback(contents === quickAsk.webContents && permission === 'media')
  )
  quickAsk.webContents.session.setPermissionCheckHandler(
    (contents, permission) => contents === quickAsk.webContents && permission === 'media'
  )
  quickAsk.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  quickAsk.webContents.on('preferred-size-changed', (_event, size) => {
    const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(size.height)))
    if (quickAsk.getContentSize()[1] !== height) {
      quickAsk.setContentSize(WIDTH, height)
    }
  })
  quickAsk.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault()
      quickAsk.hide()
    }
  })
  quickAsk.on('blur', () => {
    if (!quickAsk.isDestroyed() && quickAsk.isVisible()) {
      quickAsk.hide()
    }
  })
  quickAsk.on('closed', () => {
    if (window === quickAsk) {
      window = null
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) {
    void quickAsk.loadURL(`${process.env.ELECTRON_RENDERER_URL}/dot-quick-ask.html`)
  } else {
    void quickAsk.loadFile(desktopRendererHtmlPath('dot-quick-ask.html'))
  }
  return quickAsk
}

export function toggleDotQuickAsk(): void {
  if (window?.isVisible()) {
    window.hide()
    return
  }
  window = window && !window.isDestroyed() ? window : createWindow()
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  window.setPosition(
    Math.round(workArea.x + (workArea.width - WIDTH) / 2),
    Math.round(workArea.y + workArea.height * 0.22)
  )
  const reveal = (): void => {
    if (window?.isDestroyed()) {
      return
    }
    window?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#00000000' : '#00000000')
    window?.show()
    window?.focus()
  }
  if (window.webContents.isLoading()) {
    window.once('ready-to-show', reveal)
  } else {
    reveal()
  }
}

export function registerDotQuickAskShortcut(): boolean {
  if (registered || isBackgroundLaunch() || process.platform !== 'darwin') {
    return false
  }
  registered = globalShortcut.register('Alt+Space', toggleDotQuickAsk)
  if (!registered) {
    console.warn('[dot-quick-ask] Alt+Space is already in use')
  }
  app.once('will-quit', () => {
    if (registered) {
      globalShortcut.unregister('Alt+Space')
    }
    registered = false
  })
  return registered
}
