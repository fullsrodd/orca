// Moves Orchimera's AI employees (agents/ai-employee-*/ in a project) into Orca Bots: name, agent,
// mission as the purpose, and a soul that names the project folder it works in.
// Usage: node migrate-employees-to-bots.mjs <orca userData> <renderer CDP port> <employee folder>...
// Safe to repeat: a bot with the same name is left as it is.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { callOrca, rendererCall } from './orca-rpc-client.mjs'

const [userDataArg, cdpPort, ...folders] = process.argv.slice(2)
const userData = resolve(userDataArg)

const readRecord = (folder) => {
  for (const name of ['.orchimera-agent.json', '.claudex-agent.json']) {
    const path = join(folder, name)
    if (existsSync(path)) {
      return JSON.parse(readFileSync(path, 'utf8'))
    }
  }
  throw new Error(`${folder}: no employee record`)
}

const soulFor = (record, project) =>
  [
    record.mission,
    '',
    `（2026-12-02 に Orchimera の AI社員「${record.name}」から移行）`,
    '',
    '## 担当',
    `- 役割: ${record.role}`,
    `- 作業するプロジェクト: \`${project}\`（このフォルダで作業し、プロジェクトの AGENTS.md / CLAUDE.md の決まりを先に守る）`,
    '- 他のセッションの作業を自分の手柄にしない。動く前に今のファイルと実行状態を確かめる。',
    '- 本人への報告は日本語で、結論を先に短く。',
    ''
  ].join('\n')

const { bots } = await callOrca(userData, 'bots.list')
for (const folderArg of folders) {
  const folder = resolve(folderArg)
  const record = readRecord(folder)
  const project = dirname(dirname(folder))
  let bot = bots.find((entry) => entry.name === record.name)
  if (bot) {
    console.log(`${record.name}: already a bot (${bot.id})`)
  } else {
    const created = await rendererCall(cdpPort, 'bots.create', {
      name: record.name,
      agent: record.defaultProvider === 'codex' ? 'codex' : 'claude',
      seed: { purpose: record.mission.slice(0, 200) }
    })
    bot = created.bot ?? created
  }
  const home = [join(userData, 'bots', bot.folder), join(homedir(), '.orca', 'bots', bot.folder)].find((path) =>
    existsSync(join(path, 'bot.json'))
  )
  if (!home) throw new Error(`${record.name}: bot home not found`)
  const botPath = join(home, 'bot.json')
  const stored = JSON.parse(readFileSync(botPath, 'utf8'))
  writeFileSync(
    botPath,
    `${JSON.stringify({ ...stored, orchimeraEmployee: { role: record.role, project } }, null, 2)}\n`
  )
  writeFileSync(join(home, 'SOUL.md'), soulFor(record, project))
  console.log(`${record.name}: created ${bot.id} at ${home}`)
}
