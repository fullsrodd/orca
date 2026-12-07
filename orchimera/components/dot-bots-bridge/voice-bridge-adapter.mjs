import { createHash } from 'node:crypto'
import { readBotContext } from './bot-context.mjs'
import { historyMessages, OrcaRuntimeClient } from './orca-runtime-client.mjs'

function stableId(kind, text) {
  return createHash('sha256').update(`${kind}\n${text}`).digest('hex').slice(0, 24)
}

function conversationItems(entries, updatedAt = 0) {
  const at = Number(updatedAt) || 0
  const occurrences = new Map()
  return entries.flatMap((entry, index) => {
    if (entry?.kind !== 'message' || !entry.text?.trim()) return []
    const kind = entry.role === 'user' ? 'user' : entry.role === 'assistant' ? 'dot' : null
    if (!kind) return []
    const content = stableId(kind, entry.text)
    const occurrence = (occurrences.get(content) ?? 0) + 1
    occurrences.set(content, occurrence)
    return [{
      id: `${content}:${occurrence}`,
      kind,
      at: Number.isFinite(entry.at) ? entry.at : at + index,
      text: entry.text
    }]
  })
}

/** Drop-in DotLink/AgentAdapter for voice-bridge, backed only by Orca's public RPC and Bot home files. */
export class OrcaBotVoiceAdapter {
  constructor({ botName = 'dot', botFolder, home, client = new OrcaRuntimeClient() } = {}) {
    this.id = 'dot'
    this.botName = botName
    this.botFolder = botFolder
    this.home = home
    this.client = client
  }

  async unavailableReason() {
    try {
      await this.client.findBot(this.botName)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  async send(request, context) {
    if (context?.signal?.aborted) return { ok: false, text: '取り消しました。', outcome: 'declined' }
    try {
      await this.post(request.prompt)
      return { ok: true, text: 'dotのHome Chatへ送りました。', outcome: 'pending' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, text: message, error: message, outcome: 'failed' }
    }
  }

  async post(text) {
    const bot = await this.client.findBot(this.botName)
    await this.client.send(await this.client.homeChat(bot), text)
  }

  async replies(since) {
    const bot = await this.client.findBot(this.botName)
    const sessionId = await this.client.homeChat(bot)
    const page = await this.client.history(sessionId, 40)
    const items = conversationItems(
      historyMessages(page).map((entry) => ({ kind: 'message', ...entry })),
      0
    ).filter((item) => item.at >= since)
    const running = page.latestTurn?.turn?.state === 'running'
    return { items, presence: { state: running ? 'thinking' : 'idle' } }
  }

  async profile() {
    const listed = await this.client.findBot(this.botName)
    const sessionId = await this.client.homeChat(listed)
    const page = await this.client.history(sessionId, 20)
    const entries = historyMessages(page).map((entry) => ({ kind: 'message', ...entry }))
    const context = await readBotContext({
      bot: { ...listed, ...(this.botFolder ? { folder: this.botFolder } : {}) },
      chats: [],
      entries,
      home: this.home
    })
    return {
      name: context.bot.name,
      instructions: context.soul,
      memories: context.memory ? context.memory.split('\n').filter((line) => line.trim()) : []
    }
  }
}

export { conversationItems }
