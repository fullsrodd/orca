// Orchimera host extension: moves a Claude or Codex chat to another local workspace. The transcript is copied
// under a new id recording the destination (main), then resumed there through AI Vault's
// resume-in-chat path; the source chat's tab closes and its conversation stays in history.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { resumeAiVaultSessionInNewChat } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { adoptsCliConversations } from '../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'

export type ChatMove = { tabId: string; sessionId: string; toWorktreeId: string }

export async function moveChatToWorkspace(move: ChatMove): Promise<void> {
  const fail = (reason: string): void => {
    toast.error(
      translate('chatMove.copyFailed', 'The conversation could not be moved ({{reason}}).', {
        reason
      })
    )
  }
  const before = await window.api.aiVault.listSessions({ force: true }).catch(() => null)
  const source = before?.sessions.find(
    (row) => !row.subagent && row.structuredSession?.sessionId === move.sessionId
  )
  if (!source || (source.agent !== 'claude' && source.agent !== 'codex')) {
    toast.error(
      translate(
        'chatMove.notSaved',
        'This chat has no saved conversation yet. Send a message, then move it.'
      )
    )
    return
  }
  const prepared = await window.api.chatPopout.prepareChatMove({
    agent: source.agent,
    sessionId: source.sessionId,
    toWorktreeId: move.toWorktreeId
  })
  if (!prepared.ok) {
    fail(prepared.reason)
    return
  }
  const after = await window.api.aiVault.listSessions({ force: true }).catch(() => null)
  const moved = after?.sessions.find((row) => row.sessionId === prepared.sessionId)
  if (!moved || !adoptsCliConversations(moved.agent)) {
    fail('not-listed')
    return
  }
  useAppStore.getState().closeUnifiedTab(move.tabId)
  await resumeAiVaultSessionInNewChat(
    moved,
    moved.agent,
    move.toWorktreeId,
    createNonSecureContextUuid()
  )
}
