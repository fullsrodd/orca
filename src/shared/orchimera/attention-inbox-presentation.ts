import { ATTENTION_KINDS, type AttentionItem, type AttentionKind } from './attention-inbox-types'

// Presentation only: which words and which button a row gets. Order and lock marks come from
// the host; readers never re-sort or re-decide them.

export type AttentionKindLabel = AttentionKind | 'other'
export type AttentionActionLabel = 'open' | 'confirm' | 'review'
export type AttentionChip =
  | { kind: 'irreversible' }
  | { kind: 'due'; dueAt: number }
  | { kind: 'lockedUnavailable' }

export type AttentionRowModel = {
  id: string
  kindLabel: AttentionKindLabel
  action: AttentionActionLabel
  chips: AttentionChip[]
  reason: string
  conversationTitle?: string
  waitingMinutes: number
}

export function attentionKindLabel(kind: string): AttentionKindLabel {
  return ATTENTION_KINDS.find((known) => known === kind) ?? 'other'
}

export function attentionAction(kind: AttentionKindLabel): AttentionActionLabel {
  if (kind === 'chrome-confirm') {
    return 'confirm'
  }
  if (kind === 'permission-approval') {
    return 'review'
  }
  return 'open'
}

/** Structural so a phone can pass a row whose kind this build does not know. */
export type AttentionRowSource = Pick<
  AttentionItem,
  | 'id'
  | 'reason'
  | 'createdAt'
  | 'dueAt'
  | 'irreversible'
  | 'lockedUnavailable'
  | 'conversationTitle'
> & { kind: string }

export function buildAttentionRowModel(item: AttentionRowSource, now: number): AttentionRowModel {
  const kindLabel = attentionKindLabel(item.kind)
  const chips: AttentionChip[] = []
  if (item.irreversible) {
    chips.push({ kind: 'irreversible' })
  }
  if (item.dueAt !== undefined) {
    chips.push({ kind: 'due', dueAt: item.dueAt })
  }
  if (item.lockedUnavailable) {
    chips.push({ kind: 'lockedUnavailable' })
  }
  return {
    id: item.id,
    kindLabel,
    action: attentionAction(kindLabel),
    chips,
    reason: item.reason,
    ...(item.conversationTitle ? { conversationTitle: item.conversationTitle } : {}),
    waitingMinutes: Math.max(0, Math.floor((now - item.createdAt) / 60_000))
  }
}

/** Japanese copy shared by the Hub and the desktop's Japanese catalog. */
export const ATTENTION_KIND_TEXT_JA: Record<AttentionKindLabel, string> = {
  'browser-handoff': '内蔵ブラウザ',
  'chrome-handoff': 'Chrome',
  'chrome-confirm': 'Chrome',
  'computer-handoff': 'Mac のアプリ',
  'permission-approval': '操作の承認',
  other: 'お願い'
}

export const ATTENTION_ACTION_TEXT_JA: Record<AttentionActionLabel, string> = {
  open: '開く',
  confirm: '確認する',
  review: '内容を見る'
}

export function formatAttentionWaitJa(minutes: number): string {
  if (minutes < 1) {
    return '待ち 1分未満'
  }
  if (minutes < 60) {
    return `待ち ${minutes}分`
  }
  const hours = Math.floor(minutes / 60)
  return `待ち ${hours}時間${minutes % 60 ? `${minutes % 60}分` : ''}`
}

export function formatAttentionDueJa(dueAt: number, now: number): string {
  const due = new Date(dueAt)
  const clock = `${due.getHours()}:${String(due.getMinutes()).padStart(2, '0')}`
  const remaining = Math.round((dueAt - now) / 60_000)
  if (remaining <= 0) {
    return `期限 ${clock}（過ぎています）`
  }
  const rest = remaining >= 60 ? `あと${Math.round(remaining / 60)}時間` : `あと${remaining}分`
  return `期限 ${clock}まで（${rest}）`
}
