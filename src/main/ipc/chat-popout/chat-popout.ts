import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import { openChatPopout } from '../../window/chat-popout-window'
import { isTrustedUIRenderer } from '../ui'
import { parseChatPopoutTarget } from '../../../shared/chat-popout/chat-popout-target'

export function registerChatPopoutHandlers(
  keybindings?: KeybindingService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('chatPopout:open')
  }
  // Only the main window opens pop-outs: a pop-out opening others would let a page spawn windows.
  ipc.handle('chatPopout:open', (event, args: unknown): boolean => {
    if (!isTrustedUIRenderer(event.sender)) {
      return false
    }
    const target = parseChatPopoutTarget(args)
    if (!target) {
      return false
    }
    openChatPopout(target, { getKeybindings: () => keybindings?.getOverrides() })
    return true
  })
}
