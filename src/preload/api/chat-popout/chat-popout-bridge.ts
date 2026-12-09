import { ipcRenderer } from 'electron'
import type { ChatPopoutTarget } from '../../../shared/chat-popout/chat-popout-target'

export const chatPopoutApi = {
  restore: (): Promise<number> => ipcRenderer.invoke('chatPopout:restore'),
  open: (target: ChatPopoutTarget): Promise<boolean> =>
    ipcRenderer.invoke('chatPopout:open', target),
  /** Copies a Claude or Codex chat's transcript, recording another workspace, before a move. */
  prepareChatMove: (args: {
    agent: 'claude' | 'codex'
    sessionId: string
    toWorktreeId: string
  }): Promise<{ ok: true; sessionId: string } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('chatMove:prepareClaudeTranscript', args)
}

export type ChatPopoutApi = typeof chatPopoutApi
