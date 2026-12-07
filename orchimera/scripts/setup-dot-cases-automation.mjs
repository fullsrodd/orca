#!/usr/bin/env node
// Shows, and never runs, the two `orca` commands the (a) route needs once the owner approves it:
//   1. give the dot Bot the taskgod-ledger MCP server as a tool of its own (`orca bot tools add`),
//   2. create the Bot's Automation that reads chathub and hands messages to `dot_cases_submit`.
// It prints the commands (and their argv as JSON) and exits. There is no --apply: running them
// is a separate, approved step. It reads no settings and starts nothing.
//
// Usage: node scripts/setup-dot-cases-automation.mjs [--bot dot] [--app <Orca.app>]
//          [--plugin-dir <orchimera-taskgod>] [--environment <home server>] [--trigger "<cron>"]
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const valueAfter = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}

if (args.includes('--help')) {
  console.log(
    'Usage: node scripts/setup-dot-cases-automation.mjs [--bot dot] [--app <Orca.app>] [--plugin-dir <dir>] [--environment <name>] [--trigger "<cron>"]\n' +
      'Prints the `orca bot tools add` and `orca automations create` commands for the dot cases route. Runs nothing; there is no --apply.'
  )
  process.exit(0)
}
if (args.includes('--apply')) {
  console.error('This script only shows the commands. Run them yourself after the owner approves them; there is no --apply.')
  process.exit(2)
}

const bot = valueAfter('--bot', 'dot')
const app = valueAfter('--app', '/Applications/Orca.app')
const pluginDir = valueAfter('--plugin-dir', join(repo, 'plugins', 'orchimera-taskgod'))
const environment = valueAfter('--environment', null)
const trigger = valueAfter('--trigger', '*/10 * * * *')
const target = environment ? ['--environment', environment] : []

// The Bot runs the plugin's MCP server with Orca's own Node. Orca's tool parser (v1.4.287,
// main-lazy-integrations XA: quote-aware tokens, no shell expressions, leading NAME=value tokens
// become the tool's env) reads this as env { ELECTRON_RUN_AS_NODE: '1' }, the executable and one
// argument.
const executable = join(app, 'Contents', 'MacOS', 'Orca')
const server = join(pluginDir, 'mcp', 'server.mjs')
const toolCommand = `ELECTRON_RUN_AS_NODE=1 ${JSON.stringify(executable)} ${JSON.stringify(server)}`

const prompt = [
  'chathub の道具で、前回から後の本人宛て・本人発のメールとチャットを読んでください。',
  '各メッセージを、根拠の原文（text）、ID（messageId と、メールはスレッドID・チャットは部屋IDの key）、時刻（at）、本人の発言かどうか（fromMe）、件名か部屋名（title）、送信者（sender）を付けて、taskgod-ledger の dot_cases_submit に渡してください。',
  '分類・状態・期限・返信の要否は付けないでください（付けても無視されます）。1回200件までに分けてください。',
  '拒否された件は理由とともに報告し、道具がエラーを返したら成功と書かずにそのまま報告してください。'
].join('')

const commands = [
  ['orca', 'bot', 'tools', 'add', toolCommand, '--name', 'taskgod-ledger', '--bot', bot, ...target],
  ['orca', 'automations', 'create', '--name', `${bot}: メール・チャットの案件取り込み`, '--bot', bot, '--trigger', trigger, '--prompt', prompt, ...target]
]

const shellQuote = (value) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`)

console.log('# 表示だけです。実行していません。本人の承認を得てから、自分で実行してください。')
if (environment) {
  console.log(`# --environment ${environment}: 自宅側のストアに作ります（Mac で作ったものは自宅では動きません）。`)
}
console.log(`# taskgod の worker（orchimera-taskgod プラグイン）が、Bot の動くホストで動いている必要があります。`)
for (const argv of commands) {
  console.log('')
  console.log(argv.map(shellQuote).join(' '))
  console.log(`# argv: ${JSON.stringify(argv)}`)
}
