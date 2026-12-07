// Orchimera host extension: a paired phone calls one of Orchimera's plugin workers. The worker keeps
// the logic (ledger, requests, Hub build, Mac app relay); the host only routes to `mobile.*` handlers.
import { defineMethod } from '../../core'
import { OrchimeraRequestParams } from '../../../../../shared/rpc-contract/orchimera/orchimera-request-params'
import { isInvalidDiscoveredPlugin } from '../../../../plugins/discovery/plugin-discovery'
import { PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS } from '../../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { requirePluginService } from '../plugins/plugins'

async function requestOrchimeraPlugin(
  params: { plugin: string; name: string; input?: unknown; timeoutMs?: number },
  signal: AbortSignal | undefined
): Promise<unknown> {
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
    throw new Error(`${params.plugin} is not installed and enabled on this computer`)
  }
  return await service.panelBridge.request({
    pluginKey: plugin.pluginKey,
    caller: { id: 'orchimera-mobile', surface: 'panel', contributionId: 'orchimera-mobile' },
    name: params.name,
    input: params.input ?? null,
    timeoutMs: params.timeoutMs ?? PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
    signal: signal ?? new AbortController().signal
  })
}

export const ORCHIMERA_REQUEST_METHODS = [
  defineMethod({
    name: 'orchimera.request',
    permission: 'workspace',
    params: OrchimeraRequestParams,
    handler: async (params, ctx) => ({ result: await requestOrchimeraPlugin(params, ctx.signal) })
  })
]
