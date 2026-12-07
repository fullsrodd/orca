import * as z from 'zod'
import {
  openEnum,
  salvagedOptional,
  salvagingArray
} from '../../../src/shared/validation/zod-salvage'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { requestOrchimera } from '../orchimera/orchimera-request'

// Checked against ComputerRelayControlState in src/shared/computer-relay-types.ts.
export const computerRelayStateSchema = z.looseObject({
  targetId: z.string(),
  phase: openEnum(['available', 'pausing', 'paused'] as const, 'available'),
  appName: salvagedOptional('appName', z.string()),
  handoff: salvagedOptional(
    'handoff',
    z.looseObject({ reason: z.string(), requestedAt: z.number() })
  ),
  agentRecentlyActive: salvagedOptional('agentRecentlyActive', z.boolean()),
  macDisplay: salvagedOptional('macDisplay', z.string())
})

const rect = z.looseObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })

// Checked against ComputerRelayElement; `kind` stays a string so a newer kind reads as plain text.
const elementSchema = z.looseObject({
  ref: z.string(),
  kind: z.string(),
  label: z.string(),
  value: salvagedOptional('value', z.string()),
  secure: salvagedOptional('secure', z.boolean()),
  checked: salvagedOptional('checked', z.boolean()),
  enabled: z.boolean(),
  depth: z.number()
})

// `kind` stays a string: a newer host's kind reads as "nothing to show" rather than failing.
export const computerWindowcastSchema = z.looseObject({
  kind: z.string(),
  state: salvagedOptional('state', computerRelayStateSchema),
  epoch: salvagedOptional('epoch', z.number()),
  jpeg: salvagedOptional('jpeg', z.string()),
  width: salvagedOptional('width', z.number()),
  height: salvagedOptional('height', z.number()),
  crop: salvagedOptional('crop', rect),
  mainOrigin: salvagedOptional('mainOrigin', z.looseObject({ x: z.number(), y: z.number() })),
  secureFocus: salvagedOptional('secureFocus', z.boolean()),
  owner: salvagedOptional('owner', z.string()),
  token: salvagedOptional('token', z.string()),
  windowTitle: salvagedOptional('windowTitle', z.string()),
  elements: salvagedOptional('elements', salvagingArray(elementSchema)),
  operable: salvagedOptional('operable', z.boolean()),
  capture: salvagedOptional('capture', z.string()),
  elementsOnly: salvagedOptional('elementsOnly', z.boolean())
})

export type MobileComputerRelayState = z.output<typeof computerRelayStateSchema>
export type MobileComputerWindowcast = z.output<typeof computerWindowcastSchema>
export type MobileComputerRelayElement = z.output<typeof elementSchema>

const computerRelayInputResultSchema = z.looseObject({
  path: salvagedOptional('path', z.string()),
  reason: salvagedOptional('reason', z.string())
})

type RelayVerdict<T> = { accepted: true; value: T } | { accepted: false }

// The Mac side is the orchimera-browser plugin's Mac-app relay; a refusal (relay off, no app) reads as nothing to show.
function relayOperation<T>(name: `mobile.${string}`, schema: z.ZodType<T>) {
  return {
    request: (
      client: UnvalidatedRpcRequestPort,
      input: z.core.util.JSONType
    ): Promise<RelayVerdict<T>> =>
      requestOrchimera(client, 'orchimera-browser', name, input, schema).then(
        (value): RelayVerdict<T> => ({ accepted: true, value }),
        (): RelayVerdict<T> => ({ accepted: false })
      ),
    interpret: (verdict: RelayVerdict<T>): RelayVerdict<T> => verdict
  }
}

export const computerWindowcast = relayOperation(
  'mobile.computer.windowcast',
  computerWindowcastSchema
)
export const computerRelayControl = relayOperation(
  'mobile.computer.control',
  computerRelayStateSchema
)
export const computerRelayInput = relayOperation(
  'mobile.computer.input',
  computerRelayInputResultSchema
)
