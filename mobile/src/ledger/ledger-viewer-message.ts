import type { LedgerViewerMessage } from '../../../src/shared/orchimera/ledger-types'

export function decodeLedgerViewerMessage(value: unknown): LedgerViewerMessage | null {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('source' in parsed) ||
    parsed.source !== 'task-common' ||
    !('type' in parsed)
  ) {
    return null
  }
  const type = parsed.type
  if (!['answer', 'revoke', 'confirm', 'open', 'state', 'view'].includes(String(type))) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TaskGod owns this closed message union; action RPC schemas validate every mutation again.
  return parsed as LedgerViewerMessage
}
