import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`).join(',')}}`
}

export function sendFingerprint(sessionId, body, control = {}) {
  return createHash('sha256')
    .update(canonicalize({ method: 'agentSession.send', sessionId, fields: { body, ...control } }))
    .digest('hex')
}

export function runtimeRequest(authToken, method, params, id = randomUUID()) {
  return { id, authToken, method, ...(params === undefined ? {} : { params }) }
}

export class OrcaRuntimeClient {
  constructor({ userData, call } = {}) {
    this.userData = userData
    this.callOverride = call
  }

  async runtimeMetadata() {
    const configured = this.userData ?? process.env.ORCA_USER_DATA_PATH
    const candidates = configured
      ? [configured]
      : [
          // The Bots build is the target after cutover. Keeping the old Orchimera profile beside it
          // must never make quick ask talk to the non-Bots runtime.
          join(homedir(), 'Library', 'Application Support', 'orca'),
          join(homedir(), 'Library', 'Application Support', 'Claudex Orca')
        ]
    for (const path of candidates) {
      try {
        const metadata = JSON.parse(await readFile(join(path, 'orca-runtime.json'), 'utf8'))
        const endpoint = metadata.transports?.find((entry) => entry.kind === 'unix')?.endpoint
        if (metadata.authToken && endpoint) return metadata
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    throw new Error('Orca runtimeが見つかりません。')
  }

  async call(method, params) {
    if (this.callOverride) return this.callOverride(method, params)
    const metadata = await this.runtimeMetadata()
    const transport = metadata.transports?.find((entry) => entry.kind === 'unix')
    if (!transport?.endpoint || !metadata.authToken) throw new Error('Orca runtimeが見つかりません。')
    return new Promise((resolve, reject) => {
      const socket = createConnection(transport.endpoint)
      let buffer = ''
      socket.setEncoding('utf8')
      const request = runtimeRequest(metadata.authToken, method, params)
      socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
      socket.on('data', (chunk) => {
        buffer += chunk
        let end
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end)
          buffer = buffer.slice(end + 1)
          if (!line.trim()) continue
          const frame = JSON.parse(line)
          if ('_keepalive' in frame) continue
          socket.end()
          if (frame.ok === false) reject(new Error(`${method}: ${frame.error?.message ?? frame.error?.code ?? 'failed'}`))
          else resolve(frame.result)
        }
      })
      socket.on('error', reject)
    })
  }

  async findBot(name) {
    const result = await this.call('bots.list')
    const key = name.toLocaleLowerCase()
    const bot = (result?.bots ?? []).find((entry) => entry?.id === name || entry?.name?.toLocaleLowerCase() === key)
    if (!bot) throw new Error(`Bot ${JSON.stringify(name)} が見つかりません。`)
    return bot
  }

  async homeChat(bot) {
    if (bot?.chatSessionId) return bot.chatSessionId
    if (!bot?.id) throw new Error('BotのHome Chatを特定できませんでした。')
    const opened = await this.call('bots.chat.open', { botId: bot.id })
    if (!opened?.sessionId) throw new Error('BotのHome Chatを開けませんでした。')
    return opened.sessionId
  }

  async history(sessionId, limit = 40) {
    const result = await this.call('agentSession.history', { sessionId, direction: 'tail', limit })
    if (result?.ok !== true || !result.page) throw new Error('BotのHome Chatを読めませんでした。')
    return result.page
  }

  async send(sessionId, text) {
    const message = String(text).trim()
    if (!message) return { sent: false, reason: 'empty' }
    const page = await this.history(sessionId, 1)
    if (!Number.isSafeInteger(page.fence) || page.fence < 1) throw new Error('Bot chatの送信fenceを取得できませんでした。')
    const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: message }] }
    const control = {}
    const clientOperationId = `${Date.now()}-${randomUUID().replaceAll('-', '')}`
    const result = await this.call('agentSession.send', {
      envelope: {
        sessionId,
        clientOperationId,
        expectedRuntimeFence: page.fence,
        payloadFingerprint: sendFingerprint(sessionId, body, control)
      },
      body,
      ...control
    })
    const submission = result?.value?.submission
    if (result?.ok !== true || !result.value?.clientMessageId || !submission) {
      throw new Error(result?.refusal?.message ?? 'BotのHome Chatへの記録を確認できませんでした。')
    }
    return { sent: true, clientMessageId: result.value.clientMessageId, receipt: result }
  }
}

export function historyMessages(page) {
  return (page?.items ?? []).flatMap((item) => {
    const body = item?.body
    if (body?.kind !== 'message' || (body.role !== 'user' && body.role !== 'assistant')) return []
    const text = (body.blocks ?? []).flatMap((block) => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n').trim()
    return text ? [{ role: body.role, text, at: Number(item.observedAt) || 0 }] : []
  })
}
