import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import WebSocket from 'ws'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const PORT = 47_900
let active: { socket: WebSocket; sender: WebContents } | null = null

function bridgeHost(): string {
  if (process.env.VOICE_BRIDGE_HOST?.trim()) {
    return process.env.VOICE_BRIDGE_HOST.trim()
  }
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      const [first, second] = entry.address.split('.').map(Number)
      if (
        entry.family === 'IPv4' &&
        !entry.internal &&
        first === 100 &&
        second >= 64 &&
        second <= 127
      ) {
        return entry.address
      }
    }
  }
  return '127.0.0.1'
}

function emit(event: unknown): void {
  if (active && !active.sender.isDestroyed()) {
    active.sender.send('dotCall:event', event)
  }
}

function emitTo(sender: WebContents, event: unknown): void {
  if (!sender.isDestroyed()) {
    sender.send('dotCall:event', event)
  }
}

function close(): void {
  const current = active
  active = null
  if (!current) {
    return
  }
  try {
    current.socket.send(JSON.stringify({ type: 'live_close' }))
  } catch {}
  current.socket.close()
}

async function start(sender: WebContents, sdp: string): Promise<{ sdp: string }> {
  close()
  let token = ''
  try {
    token = (await readFile(join(homedir(), '.voice-bridge', 'token'), 'utf8')).trim()
  } catch {
    throw new Error('voiceGPT（voice-bridge）が見つかりません。')
  }
  if (!token) {
    throw new Error('voiceGPT（voice-bridge）が見つかりません。')
  }
  const socket = new WebSocket(
    `ws://${bridgeHost()}:${Number(process.env.VOICE_BRIDGE_PORT ?? PORT)}`
  )
  active = { socket, sender }
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (message: string): void => {
      if (!settled) {
        settled = true
        reject(new Error(message))
      }
      emitTo(sender, { type: 'error', message })
    }
    const timer = setTimeout(() => fail('通話を開始できませんでした（応答がありません）。'), 45_000)
    socket.on('open', () =>
      socket.send(
        JSON.stringify({
          type: 'hello',
          token,
          supportedTargets: ['dot'],
          features: ['transcripts']
        })
      )
    )
    socket.on('message', (data) => {
      let frame: unknown
      try {
        frame = JSON.parse(String(data))
      } catch {
        return
      }
      if (!isRecord(frame)) {
        return
      }
      if (frame.type === 'ready') {
        const dot = (Array.isArray(frame.targets) ? frame.targets : []).find(
          (target) => isRecord(target) && target.id === 'dot'
        )
        if (!isRecord(dot) || dot.available !== true) {
          fail(
            isRecord(dot) && typeof dot.reason === 'string'
              ? dot.reason
              : 'voiceGPTがdotに対応していません。'
          )
          return
        }
        socket.send(JSON.stringify({ type: 'live_offer', requestId, sdp, target: 'dot' }))
      } else if (frame.type === 'live_answer' && typeof frame.sdp === 'string') {
        clearTimeout(timer)
        settled = true
        resolve({ sdp: frame.sdp })
      } else if (frame.type === 'live_error' || frame.type === 'error') {
        fail(typeof frame.message === 'string' ? frame.message : '通話でエラーが起きました。')
      } else if (frame.type === 'live_transcript') {
        emit(frame)
      }
    })
    socket.on('error', () => fail('voiceGPT（voice-bridge）に接続できませんでした。'))
    socket.on('close', () => {
      clearTimeout(timer)
      if (active?.socket === socket) {
        active = null
        emitTo(sender, { type: 'closed' })
      }
    })
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object')
}

export function registerDotVoiceCallHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('dotCall:start')
    ipcMain.removeHandler('dotCall:end')
  }
  ipc.handle('dotCall:start', (event, input: unknown) => {
    const sdp = input && typeof input === 'object' && 'sdp' in input ? input.sdp : null
    if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length > 131_072) {
      throw new Error('音声接続情報が不正です。')
    }
    return start(event.sender, sdp)
  })
  ipc.handle('dotCall:end', (event) => {
    if (active?.sender === event.sender) {
      close()
    }
    return { ok: true }
  })
}
