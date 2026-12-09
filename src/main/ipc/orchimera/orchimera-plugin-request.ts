import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isTrustedUIRenderer } from '../ui'
import { requirePluginService } from '../../runtime/rpc/methods/plugins/plugins'
import { isInvalidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import { PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'

const DESKTOP_METHODS = new Map([
  [
    'orchimera-browser',
    new Set([
      'requests.read',
      'requests.open',
      'chrome.settings.read',
      'chrome.settings.rename',
      'chrome.settings.lend'
    ])
  ],
  [
    'orchimera-taskgod',
    new Set([
      'ledger.overview',
      'ledger.workspaces',
      'ledger.context',
      'ledger.action',
      'ledger.consult',
      'ledger.url',
      'ledger.settings.read',
      'ledger.settings.save'
    ])
  ],
  ['orchimera-agent-care', new Set(['dot.quickAsk.read', 'dot.quickAsk.send'])]
])

type DesktopPluginRequest = {
  plugin: string
  name: string
  input?: unknown
  timeoutMs?: number
}

function parseDesktopRequest(raw: unknown): DesktopPluginRequest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('invalid Orchimera request')
  }
  const plugin = 'plugin' in raw && typeof raw.plugin === 'string' ? raw.plugin : null
  const name = 'name' in raw && typeof raw.name === 'string' ? raw.name : null
  if (!plugin || !name) {
    throw new Error('Orchimera desktop operation is not allowed')
  }
  const methods = DESKTOP_METHODS.get(plugin)
  if (!methods || !methods.has(name)) {
    throw new Error('Orchimera desktop operation is not allowed')
  }
  const timeoutMs = 'timeoutMs' in raw ? raw.timeoutMs : undefined
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1_000 ||
      timeoutMs > 120_000)
  ) {
    throw new Error('invalid Orchimera request timeout')
  }
  return {
    plugin,
    name,
    ...('input' in raw ? { input: raw.input } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  }
}

export function registerOrchimeraPluginRequestHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('orchimera:pluginRequest')
  }
  ipc.handle('orchimera:pluginRequest', async (event, raw: unknown) => {
    if (!isTrustedUIRenderer(event.sender)) {
      throw new Error('trusted Orchimera UI only')
    }
    const params = parseDesktopRequest(raw)
    const service = requirePluginService()
    await service.whenReady()
    const plugin = service
      .getDiscovered()
      .find(
        (candidate) =>
          !isInvalidDiscoveredPlugin(candidate) &&
          candidate.manifest.id === params.plugin &&
          service.isApprovedPlugin(candidate)
      )
    if (!plugin || isInvalidDiscoveredPlugin(plugin) || !plugin.manifest.main) {
      throw new Error(`${params.plugin} is not installed and enabled`)
    }
    return service.panelBridge.request({
      pluginKey: plugin.pluginKey,
      caller: { id: 'orchimera-renderer', surface: 'panel', contributionId: 'orchimera-renderer' },
      name: params.name,
      input: params.input ?? null,
      timeoutMs: params.timeoutMs ?? PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
      signal: new AbortController().signal
    })
  })
}
