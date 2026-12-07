// Orchimera host extension: "Open in New Window" for a structured chat tab.
import { useMemo } from 'react'
import { AppWindow } from 'lucide-react'
import { useAppStore } from '@/store'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import {
  parseChatPopoutTarget,
  type ChatPopoutTarget
} from '../../../../shared/chat-popout/chat-popout-target'

export function useChatPopoutTarget(
  worktreeId: string,
  unifiedTabId: string
): ChatPopoutTarget | null {
  // Select one string so the menu re-renders only when what the window would open changes.
  const encoded = useAppStore((state) => {
    const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (row) => row.id === unifiedTabId
    )
    if (!tab || !isStructuredTab(tab) || !tab.entityId) {
      return null
    }
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    if (!owner) {
      return null
    }
    const target: ChatPopoutTarget = {
      tabId: tab.id,
      worktreeId: tab.worktreeId,
      sessionId: tab.entityId,
      agent: String(tab.agentSessionAgent),
      owner,
      title: tab.customLabel ?? tab.generatedLabel ?? tab.label ?? ''
    }
    return JSON.stringify(target)
  })
  return useMemo(() => (encoded ? parseChatPopoutTarget(JSON.parse(encoded)) : null), [encoded])
}

export function OpenChatPopoutMenuItem({
  worktreeId,
  unifiedTabId
}: {
  worktreeId: string
  unifiedTabId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const target = useChatPopoutTarget(worktreeId, unifiedTabId)
  if (!target) {
    return null
  }
  return (
    <ContextMenuItem onSelect={() => void window.api.chatPopout.open(target)}>
      <AppWindow className="size-3.5 shrink-0" />
      {t('chatPopout.openInNewWindow', 'Open in New Window')}
    </ContextMenuItem>
  )
}
