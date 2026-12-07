import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'
import type { HubVoiceSelection } from './hub-destinations'

/**
 * The agent pane the voice screen should address for a session tab. Only terminal tabs have
 * the `tabId:leafId` pane key the voice bridge sends to; other tab kinds return nothing and
 * the voice screen opens without a preselected conversation.
 */
export function hubVoiceSelectionForTab(
  tab: MobileSessionTab | undefined,
  worktreeName: string | undefined,
  tabTitle: string
): HubVoiceSelection | undefined {
  if (tab?.type !== 'terminal' || !tab.leafId) {
    return undefined
  }
  const title = [worktreeName?.trim(), tabTitle.trim()].filter(Boolean).join(': ')
  return { paneKey: `${tab.parentTabId ?? tab.id}:${tab.leafId}`, title: title || 'Orca' }
}
