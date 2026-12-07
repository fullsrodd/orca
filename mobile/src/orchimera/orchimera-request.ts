// Orchimera Hub: the phone reaches Orchimera's plugin workers on a paired computer through one
// host method, `orchimera.request`, which admits only their `mobile.*` handlers.
import * as z from 'zod'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

export type OrchimeraPlugin = 'orchimera-taskgod' | 'orchimera-browser' | 'orchimera-hub'

const orchimeraRequest = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchimera.request',
    method: 'orchimera.request',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('orchimera-answered', z.object({ result: z.unknown() }))
  })
)

/** One `mobile.*` handler's answer, read through `schema`; throws the host's or the worker's refusal. */
export async function requestOrchimera<T>(
  client: UnvalidatedRpcRequestPort,
  plugin: OrchimeraPlugin,
  name: `mobile.${string}`,
  input: z.core.util.JSONType | undefined,
  schema: z.ZodType<T>,
  timeoutMs?: number
): Promise<T> {
  const answer = orchimeraRequest.interpret(
    await orchimeraRequest.request(client, {
      plugin,
      name,
      ...(input === undefined ? {} : { input }),
      ...(timeoutMs === undefined ? {} : { timeoutMs })
    })
  )
  return schema.parse(answer.result)
}
