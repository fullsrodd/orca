// Moves the Orchimera dot into an Orca Bot named "dot": its soul (migration/dot-SOUL.md) and its
// memory files (USER/NOTICES/TOOLS, people, projects, daily notes) under the bot's memory/.
// Usage: node migrate-dot-to-bot.mjs <orca userData> <dot memory dir> <renderer CDP port>
// Creating a bot is an owner action Orca refuses from the CLI socket, so it goes through the renderer.
// Safe to repeat: an existing "dot" bot is reused and only files it does not have yet are added.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { callOrca, rendererCall } from './orca-rpc-client.mjs'

const [userData, dotDir] = process.argv.slice(2, 4).map((path) => resolve(path))
const cdpPort = process.argv[4]
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BOT_NAME = 'dot'

const listed = await callOrca(userData, 'bots.list')
let bot = listed.bots.find((entry) => entry.name === BOT_NAME)
if (!bot) {
  const params = {
    name: BOT_NAME,
    agent: 'codex',
    seed: {
      purpose: '本人（古谷さん）専属の秘書。メール・チャット・予定・進行中の作業を見張り、本人の手を煩わせずに最後まで片付ける。'
    }
  }
  const created = await rendererCall(cdpPort, 'bots.create', params)
  bot = created.bot ?? created
  console.log(`created bot ${bot.id}`)
} else {
  console.log(`reusing bot ${bot.id}`)
}

// Same rule as Orca's botsRootFolder: the default profile keeps bots in ~/.orca/bots.
const home = [join(userData, 'bots', bot.folder), join(homedir(), '.orca', 'bots', bot.folder)].find((path) =>
  existsSync(join(path, 'bot.json'))
)
if (!home) {
  throw new Error(`bot folder ${bot.folder} not found`)
}

const soulPath = join(home, 'SOUL.md')
const soul = readFileSync(join(repo, 'migration', 'dot-SOUL.md'), 'utf8')
if (!readFileSync(soulPath, 'utf8').includes('Orchimera の dot から移行')) {
  writeFileSync(soulPath, soul)
}

const memory = join(home, 'memory')
const copyIfMissing = (from, to) => {
  if (existsSync(from) && !existsSync(to)) {
    mkdirSync(dirname(to), { recursive: true })
    cpSync(from, to, { recursive: true })
  }
}
copyIfMissing(join(dotDir, 'USER.md'), join(memory, 'user.md'))
copyIfMissing(join(dotDir, 'NOTICES.md'), join(memory, 'notices.md'))
copyIfMissing(join(dotDir, 'TOOLS.md'), join(memory, 'tools.md'))
copyIfMissing(join(dotDir, 'people'), join(memory, 'people'))
copyIfMissing(join(dotDir, 'projects'), join(memory, 'projects'))
copyIfMissing(join(dotDir, 'memory'), join(memory, 'daily'))

// MEMORY.md: one line per fact, pointing at the files above.
const indexLines = (file, folder) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('- ['))
        .map((line) => line.replace(/\]\(([^)]+)\)/, (_m, target) => `](memory/${folder}/${target})`))
    : []
const lines = [
  '- 本人の好み・予定の組み方・話し方・任せ方: memory/user.md（会話の前に必ず読む。2026-12-02 dot から移行）',
  '- 知らせる・知らせないの決まり: memory/notices.md（先回りで知らせる前に必ず読む）',
  '- 返信・送信の道具、リンクの形式、置き場所、依頼文に書くこと: memory/tools.md',
  '- 日々のメモ: memory/daily/YYYY-MM-DD.md（新しい会話では直近2日分を読む）',
  ...indexLines(join(dotDir, 'people', 'INDEX.md'), 'people'),
  ...indexLines(join(dotDir, 'projects', 'INDEX.md'), 'projects')
]
const memoryPath = join(home, 'MEMORY.md')
const current = readFileSync(memoryPath, 'utf8')
const missing = lines.filter((line) => !current.includes(line))
if (missing.length) {
  writeFileSync(memoryPath, `${current.replace(/\n*$/, '\n')}${missing.join('\n')}\n`)
}
console.log(`bot home ${home}: ${readdirSync(memory).length} memory entries, ${missing.length} index lines added`)
