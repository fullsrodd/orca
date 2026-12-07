import { ipcRenderer } from 'electron'
import type { ChatPopoutTarget } from '../../../shared/chat-popout/chat-popout-target'

export const chatPopoutApi = {
  open: (target: ChatPopoutTarget): Promise<boolean> =>
    ipcRenderer.invoke('chatPopout:open', target)
}

export type ChatPopoutApi = typeof chatPopoutApi
