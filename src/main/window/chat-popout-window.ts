// Orchimera host extension: one structured chat in its own OS window, driven by the same runtime RPC as the main pane.
import { BrowserWindow, nativeTheme } from 'electron'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import {
  isBackgroundLaunch,
  showWindowWithoutStealingFocus
} from './activation/foreground-activation-policy'
import { installPrivilegedWindowNavigationPolicy } from './security/privileged-window-navigation'
import type { KeybindingOverrides } from '../../shared/keybindings/types'
import { installCompanionWindowZoom } from './companion-window-zoom'
import { isMacAppPasteInput } from './editing/mac-app-paste-input'
import {
  chatPopoutKey,
  chatPopoutQuery,
  type ChatPopoutTarget
} from '../../shared/chat-popout/chat-popout-target'

// Why its own partition: Chromium shares zoom by origin, and the popout keeps its own zoom.
const CHAT_POPOUT_PARTITION = 'orca-chat-popout'
const windowsByKey = new Map<string, BrowserWindow>()

export function listChatPopoutKeys(): string[] {
  return [...windowsByKey.entries()]
    .filter(([, window]) => !window.isDestroyed())
    .map(([key]) => key)
}

export function openChatPopout(
  target: ChatPopoutTarget,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): BrowserWindow {
  const key = chatPopoutKey(target)
  const existing = windowsByKey.get(key)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) {
      existing.restore()
    }
    if (!isBackgroundLaunch()) {
      existing.focus()
    }
    return existing
  }
  const window = new BrowserWindow({
    width: 880,
    height: 820,
    minWidth: 420,
    minHeight: 360,
    title: target.title || 'Orca Chat',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      partition: CHAT_POPOUT_PARTITION,
      webviewTag: false
    }
  })
  windowsByKey.set(key, window)
  installPrivilegedWindowNavigationPolicy(window.webContents)
  // Isolated sessions do not inherit the main session's deny-by-default permission policy.
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false)
  )
  window.webContents.session.setPermissionCheckHandler(() => false)
  window.webContents.on('before-input-event', (event, input) => {
    if (isMacAppPasteInput(input)) {
      event.preventDefault()
      window.webContents.send('ui:appMenuPaste')
    }
  })
  installCompanionWindowZoom(window, options.getKeybindings)
  window.once('ready-to-show', () => showWindowWithoutStealingFocus(window))
  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  window.on('closed', () => {
    if (windowsByKey.get(key) === window) {
      windowsByKey.delete(key)
    }
  })
  const query = chatPopoutQuery(target)
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/chat-popout.html?${query}`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('chat-popout.html'), { search: query })
  }
  return window
}

export function closeAllChatPopouts(): void {
  for (const window of windowsByKey.values()) {
    if (!window.isDestroyed()) {
      window.close()
    }
  }
  windowsByKey.clear()
}
