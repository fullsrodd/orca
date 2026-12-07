import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const SOUL_LIMIT = 4_000
const MEMORY_LIMIT = 6_000
const RECENT_LINES = 12
const RECENT_LINE_LIMIT = 500

function within(text, limit) {
  return Array.from(String(text ?? '').trim()).slice(0, limit).join('')
}

async function readOptional(path, readText) {
  try {
    return await readText(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

export function botHomePath(bot, { home = homedir() } = {}) {
  if (!bot?.folder || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(bot.folder)) {
    throw new Error('Botのホーム名が不正です。')
  }
  return join(home, '.orca', 'bots', bot.folder)
}

export async function readBotContext({ bot, chats, entries = [], home, readText = (path) => readFile(path, 'utf8') }) {
  const root = botHomePath(bot, { home })
  const [soul, memory] = await Promise.all([
    readOptional(join(root, 'SOUL.md'), readText),
    readOptional(join(root, 'MEMORY.md'), readText)
  ])
  const homeChat = chats.find((chat) => chat?.home === true) ?? chats[0]
  const transcript = entries.flatMap((entry) =>
    entry?.kind === 'message' && (entry.role === 'user' || entry.role === 'assistant')
      ? [{ role: entry.role, text: entry.text }]
      : []
  )
  const fallback = [
    ...(homeChat?.lastAsked ? [{ role: 'user', text: homeChat.lastAsked }] : []),
    ...(homeChat?.lastSaid ? [{ role: 'assistant', text: homeChat.lastSaid }] : [])
  ]
  const recent = (transcript.length ? transcript : fallback)
    .slice(-RECENT_LINES)
    .map((line) => ({ role: line.role, text: within(line.text, RECENT_LINE_LIMIT) }))
    .filter((line) => line.text)

  return {
    bot: { id: bot.id, name: bot.name, folder: bot.folder },
    soul: within(soul, SOUL_LIMIT),
    memory: within(memory, MEMORY_LIMIT),
    recent
  }
}

export function buildVoiceInstructions(context) {
  const name = context.bot.name || 'dot'
  const lines = [
    `あなたはBot「${name}」の音声です。Home Chatと同じ一人として、日本語で短く自然に話してください。`,
    '挨拶・相づち・聞き返し以外の依頼や質問は、ユーザーの発話を言い換えずBotへ渡してください。',
    'Botの返答は内容を足さず、話し言葉として自然に聞こえる範囲だけ整えて読み上げてください。',
    'URL、コード、ファイルパス、長い一覧は読み上げず、チャットに残っていると伝えてください。'
  ]
  if (context.soul) lines.push('## SOUL.md', context.soul)
  if (context.memory) lines.push('## MEMORY.md', context.memory)
  if (context.recent.length) {
    lines.push(
      '## Home Chatの直近会話',
      ...context.recent.map((line) => `${line.role === 'user' ? 'ユーザー' : name}: ${line.text}`)
    )
  }
  return lines.join('\n')
}
