import * as z from 'zod'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import type {
  LedgerContext,
  LedgerContextOptions,
  LedgerOverview,
  LedgerViewerOptions
} from '../../../src/shared/orchimera/ledger-types'
import { requestOrchimera } from '../orchimera/orchimera-request'

// The Mac side is the orchimera-taskgod plugin's `mobile.ledger.*` handlers (TaskGod's own API).
const viewerReply = z.object({ html: z.string() })
const actionReply = z.object({ result: z.unknown() })
// TaskGod owns these shapes; the screen reads them defensively, so an object is enough here.
const isObject = (value: unknown): boolean => typeof value === 'object' && value !== null
const overviewReply = z.object({
  overview: z.custom<LedgerOverview>((value) => isObject(value))
})
const contextReply = z.object({ context: z.custom<LedgerContext>((value) => isObject(value)) })

const json = (value: unknown): z.core.util.JSONType =>
  z.json().parse(JSON.parse(JSON.stringify(value)))

export const readMobileLedger = (client: UnvalidatedRpcRequestPort, options: LedgerViewerOptions) =>
  requestOrchimera(
    client,
    'orchimera-taskgod',
    'mobile.ledger.personViewer',
    json(options),
    viewerReply
  )

export const readMobileLedgerOverview = (client: UnvalidatedRpcRequestPort) =>
  requestOrchimera(client, 'orchimera-taskgod', 'mobile.ledger.overview', undefined, overviewReply)

export const readMobileLedgerContext = (
  client: UnvalidatedRpcRequestPort,
  options: LedgerContextOptions
) =>
  requestOrchimera(
    client,
    'orchimera-taskgod',
    'mobile.ledger.context',
    json(options),
    contextReply
  )

export const runMobileLedgerAction = (
  client: UnvalidatedRpcRequestPort,
  params:
    | { type: 'answer'; askId: string; label: string }
    | { type: 'revoke'; decisionId: string }
    | { type: 'confirm'; relationId: string }
    | { type: 'state'; itemId: string; state: 'open' | 'rejected' }
) =>
  requestOrchimera(client, 'orchimera-taskgod', 'mobile.ledger.personAction', params, actionReply)
