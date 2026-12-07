import {
  ATTENTION_ACTION_TEXT_JA,
  ATTENTION_KIND_TEXT_JA,
  buildAttentionRowModel,
  formatAttentionDueJa,
  formatAttentionWaitJa,
  type AttentionChip
} from '../../../src/shared/orchimera/attention-inbox-presentation'
import type {
  MobileAttentionItem,
  MobileAttentionSnapshot
} from './mobile-attention-inbox-operations'

export type MobileAttentionRow = {
  key: string
  hostId: string
  item: MobileAttentionItem
  kindText: string
  actionText: string
  chips: { key: string; text: string; tone: 'danger' | 'due' | 'lock' }[]
  reason: string
  meta: string
}

export type MobileAttentionHomeModel =
  | { mode: 'none'; otherWaitingCount: number }
  | { mode: 'one'; row: MobileAttentionRow; otherWaitingCount: number }
  | { mode: 'list'; rows: MobileAttentionRow[]; otherWaitingCount: number }

function chipView(chip: AttentionChip, now: number): MobileAttentionRow['chips'][number] {
  if (chip.kind === 'irreversible') {
    return { key: chip.kind, text: '取り消せない', tone: 'danger' }
  }
  if (chip.kind === 'lockedUnavailable') {
    return {
      key: chip.kind,
      text: 'このアプリはロック中は操作できません。Mac の前で解除してください',
      tone: 'lock'
    }
  }
  return { key: chip.kind, text: formatAttentionDueJa(chip.dueAt, now), tone: 'due' }
}

/**
 * The Home section for every host that serves the inbox. Each host's order is kept as sent;
 * hosts follow the Home host order. A host without the capability contributes nothing.
 */
export function buildMobileAttentionHomeModel(
  snapshots: readonly { hostId: string; snapshot: MobileAttentionSnapshot }[],
  now: number
): MobileAttentionHomeModel {
  const rows: MobileAttentionRow[] = []
  let otherWaitingCount = 0
  for (const { hostId, snapshot } of snapshots) {
    otherWaitingCount += snapshot.otherWaitingCount ?? 0
    // Why no sort: the host already ordered the rows; readers never re-decide it.
    for (const item of snapshot.items) {
      const model = buildAttentionRowModel(item, now)
      rows.push({
        key: `${hostId}:${item.id}`,
        hostId,
        item,
        kindText: ATTENTION_KIND_TEXT_JA[model.kindLabel],
        actionText: ATTENTION_ACTION_TEXT_JA[model.action],
        chips: model.chips.map((chip) => chipView(chip, now)),
        reason: model.reason,
        meta: [model.conversationTitle, formatAttentionWaitJa(model.waitingMinutes)]
          .filter(Boolean)
          .join(' ・ ')
      })
    }
  }
  if (rows.length === 0) {
    return { mode: 'none', otherWaitingCount }
  }
  const first = rows[0]
  return rows.length === 1 && first
    ? { mode: 'one', row: first, otherWaitingCount }
    : { mode: 'list', rows, otherWaitingCount }
}
