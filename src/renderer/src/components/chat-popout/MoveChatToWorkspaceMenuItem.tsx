// Orchimera host extension: "Move to Workspace" for a structured chat tab.
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { FolderInput } from 'lucide-react'
import { useAppStore } from '@/store'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { moveChatToWorkspace } from '@/lib/agent-session/move/move-chat-to-workspace'
import { useChatPopoutTarget } from './OpenChatPopoutMenuItem'

export function MoveChatToWorkspaceMenuItem({
  worktreeId,
  unifiedTabId
}: {
  worktreeId: string
  unifiedTabId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const chat = useChatPopoutTarget(worktreeId, unifiedTabId)
  // Same execution host only: the conversation's files live where its agent ran.
  const destinations = useAppStore(
    useShallow((state) =>
      chat
        ? getIndexedAllWorktrees(selectWorktreesByRepo(state))
            .filter(
              (row) =>
                row.id !== worktreeId &&
                !row.isArchived &&
                structuredAgentSessionTargetForTab(state, { worktreeId: row.id })?.kind ===
                  structuredAgentSessionTargetForTab(state, { worktreeId })?.kind
            )
            .map((row) => `${row.id}\0${row.displayName}`)
        : []
    )
  )
  const rows = useMemo(
    () =>
      destinations.map((entry) => {
        const cut = entry.indexOf('\0')
        return { id: entry.slice(0, cut), name: entry.slice(cut + 1) }
      }),
    [destinations]
  )
  // Claude only: a Codex rollout records its folder, which adoption checks.
  if (
    !chat ||
    chat.kind === 'workspace' ||
    (chat.agent !== 'claude' && chat.agent !== 'codex') ||
    rows.length === 0
  ) {
    return null
  }
  const move = (toWorktreeId: string): void => {
    void moveChatToWorkspace({ tabId: unifiedTabId, sessionId: chat.sessionId, toWorktreeId })
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <FolderInput className="size-3.5 shrink-0" />
        {t('chatMove.moveToWorkspace', 'Move to Workspace')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          {rows.map(({ id, name }) => (
            <ContextMenuItem key={id} onSelect={() => move(id)}>
              <span className="truncate">{name}</span>
            </ContextMenuItem>
          ))}
        </div>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
