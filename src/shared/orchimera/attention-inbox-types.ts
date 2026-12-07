// One pending request for the person, owned by the execution host's attention inbox.
// See docs/design/attention-inbox/design.md.

export const ATTENTION_INBOX_RUNTIME_CAPABILITY = 'attention-inbox.v1' as const

export const ATTENTION_KINDS = [
  'browser-handoff',
  'chrome-handoff',
  'chrome-confirm',
  'computer-handoff',
  'permission-approval'
] as const

export type AttentionKind = (typeof ATTENTION_KINDS)[number]

export const ATTENTION_REASON_MAX_LENGTH = 200
export const ATTENTION_REMINDER_DELAY_MS = 15 * 60_000

export type AttentionTarget =
  | { kind: 'browser-page'; browserPageId: string }
  | { kind: 'computer-app'; targetId: string }
  | { kind: 'approval'; paneKey: string; groupId: string }
  | { kind: 'session' }

/** What a producer writes. The inbox alone stamps order, lock marks and titles. */
export type AttentionItemInput = {
  /** Unique in the inbox; also the alert's notificationId. */
  id: string
  kind: AttentionKind
  /** Already redacted by the producer; trimmed to ATTENTION_REASON_MAX_LENGTH. */
  reason: string
  createdAt: number
  dueAt?: number
  irreversible?: boolean
  worktreeId?: string
  paneKey?: string
  target: AttentionTarget
  /** Mac-app handoff whose app exposes nothing the phone can operate; shown only while locked. */
  lockedUnavailable?: boolean
}

export type AttentionItem = AttentionItemInput & {
  order: number
  conversationTitle?: string
}

export type AttentionInboxSnapshot = {
  revision: number
  /** Already in display order; readers never re-sort. */
  items: AttentionItem[]
  /** Conversations waiting for input that carry no request of their own. */
  otherWaitingCount: number
  macLocked?: boolean
}

export const EMPTY_ATTENTION_INBOX_SNAPSHOT: AttentionInboxSnapshot = {
  revision: 0,
  items: [],
  otherWaitingCount: 0
}

export function normalizeAttentionReason(reason: string): string {
  const normalized = reason.replace(/\s+/g, ' ').trim()
  return normalized.length <= ATTENTION_REASON_MAX_LENGTH
    ? normalized
    : `${normalized.slice(0, ATTENTION_REASON_MAX_LENGTH - 1)}…`
}

/**
 * Display order, decided once by the host: nearest deadline first, then irreversible
 * actions, then the longest wait, then id so equal rows never swap between readers.
 */
export function compareAttentionItems(a: AttentionItemInput, b: AttentionItemInput): number {
  const aDue = a.dueAt ?? Number.POSITIVE_INFINITY
  const bDue = b.dueAt ?? Number.POSITIVE_INFINITY
  if (aDue !== bDue) {
    return aDue < bDue ? -1 : 1
  }
  const aIrreversible = a.irreversible === true
  const bIrreversible = b.irreversible === true
  if (aIrreversible !== bIrreversible) {
    return aIrreversible ? -1 : 1
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
