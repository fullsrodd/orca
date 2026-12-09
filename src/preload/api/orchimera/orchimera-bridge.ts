import { ipcRenderer } from 'electron'

export const orchimeraApi = {
  pluginRequest: (request: {
    plugin: string
    name: string
    input?: unknown
    timeoutMs?: number
  }): Promise<unknown> => ipcRenderer.invoke('orchimera:pluginRequest', request)
}

export type OrchimeraApi = typeof orchimeraApi
