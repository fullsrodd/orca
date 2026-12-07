import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/validation/zod-salvage'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { requestOrchimera } from '../orchimera/orchimera-request'

// Checked against AttentionInboxSnapshot in src/shared/orchimera/attention-inbox-types.ts. `kind` and the
// target kind stay plain strings: an arm a newer host adds still renders as a plain request.
const targetSchema = z.looseObject({
  kind: z.string(),
  browserPageId: salvagedOptional('browserPageId', z.string()),
  targetId: salvagedOptional('targetId', z.string()),
  paneKey: salvagedOptional('paneKey', z.string()),
  groupId: salvagedOptional('groupId', z.string())
})

const itemSchema = z.looseObject({
  id: z.string(),
  kind: z.string(),
  reason: z.string(),
  createdAt: z.number(),
  order: z.number(),
  target: targetSchema,
  dueAt: salvagedOptional('dueAt', z.number()),
  irreversible: salvagedOptional('irreversible', z.boolean()),
  lockedUnavailable: salvagedOptional('lockedUnavailable', z.boolean()),
  worktreeId: salvagedOptional('worktreeId', z.string()),
  paneKey: salvagedOptional('paneKey', z.string()),
  conversationTitle: salvagedOptional('conversationTitle', z.string())
})

export const attentionInboxSnapshotSchema = z.looseObject({
  revision: z.number(),
  items: salvagingArray(itemSchema),
  otherWaitingCount: salvagedOptional('otherWaitingCount', z.number()),
  macLocked: salvagedOptional('macLocked', z.boolean())
})

export type MobileAttentionItem = z.output<typeof itemSchema>
export type MobileAttentionSnapshot = z.output<typeof attentionInboxSnapshotSchema>

const PLUGINS = ['orchimera-browser'] as const

/** The computer's open requests: Orchimera's browser (built-in and Chrome handoffs) and Mac-app relay
 *  plugins each answer `mobile.attention.list`; a computer without one just contributes nothing. */
export async function readAttentionInbox(
  client: UnvalidatedRpcRequestPort
): Promise<MobileAttentionSnapshot | null> {
  const answers = await Promise.all(
    PLUGINS.map((plugin) =>
      requestOrchimera(
        client,
        plugin,
        'mobile.attention.list',
        undefined,
        attentionInboxSnapshotSchema,
        8_000
      ).catch(() => null)
    )
  )
  const read = answers.filter((answer): answer is MobileAttentionSnapshot => answer !== null)
  if (read.length === 0) {
    return null
  }
  return {
    revision: Math.max(...read.map((answer) => answer.revision)),
    items: read.flatMap((answer) => answer.items).map((item, order) => ({ ...item, order })),
    macLocked: read.some((answer) => answer.macLocked === true)
  }
}
