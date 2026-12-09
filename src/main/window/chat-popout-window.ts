// Orchimera host extension: one structured chat in its own OS window, driven by the same runtime RPC as the main pane.
import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  parseChatPopoutTarget,
  type ChatPopoutTarget
} from '../../shared/chat-popout/chat-popout-target'

// Why its own partition: Chromium shares zoom by origin, and the popout keeps its own zoom.
const CHAT_POPOUT_PARTITION = 'orca-chat-popout'
const windowsByKey = new Map<string, BrowserWindow>()
const targetsByKey = new Map<string, ChatPopoutTarget>()
const RESTORE_FILE = 'chat-popouts.json'
let restoreInitialized = false
let quitting = false

type SavedChatPopout = { target: ChatPopoutTarget; bounds?: Electron.Rectangle }

function restoreFile(): string {
  return join(app.getPath('userData'), RESTORE_FILE)
}

async function saveChatPopouts(): Promise<void> {
  const entries: SavedChatPopout[] = []
  for (const [key, target] of targetsByKey) {
    const window = windowsByKey.get(key)
    if (!window || window.isDestroyed()) {
      continue
    }
    entries.push({
      target,
      ...(!window.isMinimized() && !window.isFullScreen() ? { bounds: window.getBounds() } : {})
    })
  }
  try {
    await writeFile(restoreFile(), JSON.stringify(entries, null, 2))
  } catch {}
}

function validBounds(value: unknown): Electron.Rectangle | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('x' in value) ||
    typeof value.x !== 'number' ||
    !('y' in value) ||
    typeof value.y !== 'number' ||
    !('width' in value) ||
    typeof value.width !== 'number' ||
    !('height' in value) ||
    typeof value.height !== 'number'
  ) {
    return undefined
  }
  const complete: Electron.Rectangle = {
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height
  }
  const visible = screen.getAllDisplays().some(({ workArea }) => {
    const width =
      Math.min(complete.x + complete.width, workArea.x + workArea.width) -
      Math.max(complete.x, workArea.x)
    const height =
      Math.min(complete.y + complete.height, workArea.y + workArea.height) -
      Math.max(complete.y, workArea.y)
    return width >= 80 && height >= 40
  })
  return visible ? complete : undefined
}

function parseSavedChatPopout(value: unknown): SavedChatPopout | null {
  if (!value || typeof value !== 'object' || !('target' in value)) {
    return null
  }
  const target = parseChatPopoutTarget(value.target)
  if (!target) {
    return null
  }
  const bounds = 'bounds' in value ? validBounds(value.bounds) : undefined
  return { target, ...(bounds ? { bounds } : {}) }
}

async function savedChatPopouts(): Promise<SavedChatPopout[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(restoreFile(), 'utf8'))
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.slice(0, 32).flatMap((entry) => {
      const saved = parseSavedChatPopout(entry)
      return saved ? [saved] : []
    })
  } catch {
    return []
  }
}

export async function restoreChatPopouts(
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {}
): Promise<number> {
  if (restoreInitialized) {
    return 0
  }
  restoreInitialized = true
  app.once('before-quit', () => {
    quitting = true
    void saveChatPopouts()
  })
  const saved = await savedChatPopouts()
  for (const entry of saved) {
    openChatPopout(entry.target, options, entry.bounds)
  }
  return saved.length
}

export function listChatPopoutKeys(): string[] {
  return [...windowsByKey.entries()]
    .filter(([, window]) => !window.isDestroyed())
    .map(([key]) => key)
}

export function openChatPopout(
  target: ChatPopoutTarget,
  options: { getKeybindings?: () => KeybindingOverrides | undefined } = {},
  restoredBounds?: Electron.Rectangle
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
    ...restoredBounds,
    minWidth: 420,
    minHeight: 360,
    title: target.title || 'Orchimera Chat',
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
  targetsByKey.set(key, target)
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
  window.on('moved', () => void saveChatPopouts())
  window.on('resized', () => void saveChatPopouts())
  window.on('page-title-updated', (event) => {
    event.preventDefault()
  })
  window.on('closed', () => {
    if (windowsByKey.get(key) === window) {
      windowsByKey.delete(key)
      if (!quitting) {
        targetsByKey.delete(key)
        void saveChatPopouts()
      }
    }
  })
  const query = chatPopoutQuery(target)
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/chat-popout.html?${query}`)
  } else {
    void window.loadFile(desktopRendererHtmlPath('chat-popout.html'), { search: query })
  }
  void saveChatPopouts()
  return window
}

export function closeAllChatPopouts(): void {
  for (const window of windowsByKey.values()) {
    if (!window.isDestroyed()) {
      window.close()
    }
  }
  windowsByKey.clear()
  targetsByKey.clear()
  void saveChatPopouts()
}
