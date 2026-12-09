import { ipcRenderer } from 'electron'

export type DotCallEvent =
  | { type: 'live_transcript'; role: 'user' | 'assistant'; text: string }
  | { type: 'error'; message: string }
  | { type: 'closed' }

export const dotCallApi = {
  start: (sdp: string): Promise<{ sdp: string }> => ipcRenderer.invoke('dotCall:start', { sdp }),
  end: (): Promise<{ ok: true }> => ipcRenderer.invoke('dotCall:end'),
  onEvent: (listener: (event: DotCallEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: DotCallEvent): void =>
      listener(payload)
    ipcRenderer.on('dotCall:event', handler)
    return () => ipcRenderer.removeListener('dotCall:event', handler)
  }
}

export type DotCallApi = typeof dotCallApi
