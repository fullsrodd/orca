import type { MobileAttentionItem } from './mobile-attention-inbox-operations'

/** The notification-shaped data an inbox row opens through the same route as its alert. */
export function attentionRowNavigationData(
  hostId: string,
  item: MobileAttentionItem
): Record<string, string> {
  const target = item.target
  return {
    hostId,
    ...(item.worktreeId ? { worktreeId: item.worktreeId } : {}),
    ...(target.kind === 'browser-page' && target.browserPageId
      ? { browserPageId: target.browserPageId }
      : {}),
    ...(target.kind === 'approval' && target.paneKey ? { paneKey: target.paneKey } : {}),
    ...(target.kind === 'computer-app' && target.targetId
      ? { computerTargetId: target.targetId }
      : {}),
    attentionItemId: item.id
  }
}
