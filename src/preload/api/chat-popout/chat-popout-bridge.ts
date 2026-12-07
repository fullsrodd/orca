import { ipcRenderer } from 'electron'
import type { ChatPopoutTarget } from '../../../shared/chat-popout/chat-popout-target'

export const chatPopoutApi = {
  open: (target: ChatPopoutTarget): Promise<boolean> =>
    ipcRenderer.invoke('chatPopout:open', target),
  /** Copies a Claude chat's transcript into another workspace's project bucket before a move. */
  prepareClaudeMove: (args: {
    sessionId: string
    toWorktreeId: string
  }): Promise<{ ok: true; sessionId: string } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('chatMove:prepareClaudeTranscript', args)
}

export type ChatPopoutApi = typeof chatPopoutApi
