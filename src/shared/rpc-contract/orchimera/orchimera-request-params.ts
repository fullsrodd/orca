import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginBridgeNameSchema } from '../../plugins/workers/plugin-panel-bridge-protocol'

/** Orchimera's plugins a paired phone may call, by manifest id. */
export const ORCHIMERA_MOBILE_PLUGINS = [
  'orchimera-taskgod',
  // Its Mac-app relay answers only after the person turns it on at the Mac (their consent, not a grant).
  'orchimera-browser',
  'orchimera-hub'
] as const

export const OrchimeraRequestParams = lazyZodSchema(() =>
  z.object({
    plugin: z.enum(ORCHIMERA_MOBILE_PLUGINS),
    // A worker opts in per handler: only `mobile.*` names are reachable from a phone.
    name: pluginBridgeNameSchema.refine(
      (name) => name.startsWith('mobile.'),
      'must start with mobile.'
    ),
    input: z.json().optional(),
    timeoutMs: z.number().int().min(1).max(120_000).optional()
  })
)
