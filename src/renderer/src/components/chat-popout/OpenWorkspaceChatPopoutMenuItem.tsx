import { useMemo } from 'react'
import { AppWindow } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isNativeChatSupportedAgent } from '../../../../shared/native-chat/native-chat-agent-support'
import { resolvePaneAgentSessionId } from '@/lib/agent-session/identity/pane-agent-session-id'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  parseChatPopoutTarget,
  type ChatPopoutSessionTarget,
  type ChatPopoutWorkspaceTarget
} from '../../../../shared/chat-popout/chat-popout-target'
import { useTranslate } from '@/i18n/use-translate'

function terminalTitle(tab: {
  customTitle: string | null
  aiVaultTitle?: { title: string } | null
  generatedTitle?: string | null
  title: string
}): string {
  return tab.customTitle || tab.aiVaultTitle?.title || tab.generatedTitle || tab.title
}

export function OpenWorkspaceChatPopoutMenuItem({
  worktreeId,
  title
}: {
  worktreeId: string
  title: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const encoded = useAppStore((state) => {
    const sessions: ChatPopoutSessionTarget[] = []
    const seen = new Set<string>()
    const terminalTabs = new Map(
      (state.tabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
    )
    const unified = state.unifiedTabsByWorktree[worktreeId] ?? []
    const orderedIds = [
      ...(state.groupsByWorktree[worktreeId] ?? []).flatMap((group) => group.tabOrder),
      ...[...unified].sort((a, b) => a.sortOrder - b.sortOrder).map((tab) => tab.id)
    ]
    const unifiedById = new Map(unified.map((tab) => [tab.id, tab]))
    for (const id of orderedIds) {
      const tab = unifiedById.get(id)
      if (!tab || seen.has(tab.id)) {
        continue
      }
      seen.add(tab.id)
      if (isStructuredTab(tab) && tab.entityId && tab.agentSessionAgent) {
        const owner = structuredAgentSessionOwnerForTab(state, tab)
        if (!owner) {
          continue
        }
        sessions.push({
          tabId: tab.id,
          worktreeId: tab.worktreeId,
          sessionId: tab.entityId,
          agent: tab.agentSessionAgent,
          owner,
          title: tab.customLabel ?? tab.generatedLabel ?? tab.label ?? ''
        })
        continue
      }
      if (tab.contentType !== 'terminal') {
        continue
      }
      const terminal = terminalTabs.get(tab.entityId)
      if (!terminal) {
        continue
      }
      const layout = state.terminalLayoutsByTabId[terminal.id]
      const leafEntries = Object.entries(layout?.ptyIdsByLeafId ?? {})
      const leaves = leafEntries.length
        ? leafEntries
        : terminal.ptyId
          ? [[layout?.activeLeafId ?? 'main', terminal.ptyId] as const]
          : []
      for (const [leafId, ptyId] of leaves) {
        const paneKey = makePaneKey(terminal.id, leafId)
        const status = state.agentStatusByPaneKey.get(paneKey)
        const sleeping = state.sleepingAgentSessionsByPaneKey[paneKey]
        const sessionId =
          resolvePaneAgentSessionId(state, paneKey) ??
          sleeping?.providerSession.id ??
          terminal.aiVaultTitle?.sessionId ??
          null
        const agent =
          status?.agentType ??
          sleeping?.agent ??
          terminal.aiVaultTitle?.agent ??
          terminal.launchAgent
        if (!sessionId || !agent || !isNativeChatSupportedAgent(agent)) {
          continue
        }
        const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(ptyId)
        sessions.push({
          mode: 'terminal',
          tabId: terminal.id,
          worktreeId,
          sessionId,
          agent,
          paneKey,
          ptyId,
          ...(status?.providerSession?.transcriptPath || sleeping?.providerSession.transcriptPath
            ? {
                transcriptPath:
                  status?.providerSession?.transcriptPath ??
                  sleeping?.providerSession.transcriptPath
              }
            : {}),
          ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {}),
          title: terminalTitle(terminal)
        })
      }
    }
    if (!sessions.length) {
      return null
    }
    const target: ChatPopoutWorkspaceTarget = {
      kind: 'workspace',
      workspaceId: worktreeId,
      title,
      sessions: sessions.slice(0, 64)
    }
    return JSON.stringify(target)
  })
  const target = useMemo(
    () => (encoded ? parseChatPopoutTarget(JSON.parse(encoded)) : null),
    [encoded]
  )
  if (!target) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={() => void window.api.chatPopout.open(target)}>
      <AppWindow className="size-3.5" />
      {t('orchimera.chatPopout.openWorkspace', '全会話を別窓で開く')}
    </DropdownMenuItem>
  )
}
