#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const apply = args.includes('--apply')
const valueAfter = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const botName = valueAfter('--bot', 'dot')
const orca = valueAfter('--orca', process.env.ORCA_BIN ?? 'orca')
const timezone = valueAfter('--timezone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
const officialApp = valueAfter(
  '--app',
  '/Users/furutanidaiki/orca/builds.noindex/official-orca-1.4.286/Orca.app'
)
const server = join(repo, 'plugins', 'orchimera-dot-planning', 'mcp', 'server.mjs')
const appExecutable = join(officialApp, 'Contents', 'MacOS', 'Orca')
const defaultToolCommand = `env ELECTRON_RUN_AS_NODE=1 ${JSON.stringify(appExecutable)} ${JSON.stringify(server)}`
const toolCommand = valueAfter('--tool-command', defaultToolCommand)

if (args.includes('--help')) {
  console.log(`Usage: node scripts/setup-dot-bot.mjs [--apply] [--bot dot] [--orca <path>] [--app <Orca.app>] [--timezone <IANA>] [--tool-command <command>]

Without --apply, prints the idempotent plan and changes nothing. With --apply, reuses the named bot, adds the read-only planning MCP when absent, and creates or edits the two named automations. It never runs an automation, creates a bot, removes an item, or edits Bot memory.`)
  process.exit(0)
}

if (!existsSync(server)) throw new Error(`MCP server not found: ${server}`)
if (toolCommand === defaultToolCommand && !existsSync(appExecutable)) {
  throw new Error(`Official Orca executable not found: ${appExecutable}`)
}

function run(commandArgs, { mutate = false } = {}) {
  if (mutate && !apply) return null
  const result = spawnSync(orca, commandArgs, { encoding: 'utf8', env: process.env })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${orca} ${commandArgs.join(' ')} failed (${result.status}): ${result.stderr || result.stdout}`)
  }
  return result.stdout
}

function json(commandArgs) {
  const output = run([...commandArgs, '--json'])
  const parsed = JSON.parse(output)
  return parsed.result ?? parsed
}

const listedBots = json(['bot', 'list'])
const bots = listedBots.bots ?? listedBots
const bot = bots.find((entry) => entry.name === botName)
if (!bot) throw new Error(`Bot ${JSON.stringify(botName)} does not exist; create it in Orca first.`)

const listedTools = json(['bot', 'tools', '--bot', botName])
const existingTool = listedTools.own?.find((entry) => entry.name === 'orchimera-dot-planning')
// The cutover also gives Codex this server; a bot inherits it from there, so an own copy is not needed.
const inheritedTool = JSON.stringify(listedTools).includes('orchimera-dot-planning') && !existingTool
if (existingTool && !String(existingTool.detail ?? '').includes('item-planning') && !String(existingTool.detail ?? '').includes('server.mjs')) {
  throw new Error('A different orchimera-dot-planning tool already exists; refusing to replace it.')
}

const proactivePrompt = [
  '定期チェックです。本人からの新しい依頼ではありません。',
  '既存Chathub MCPで最近のチャット・LINE・メール候補を読み、orchimera-sourcesで原文履歴と根拠を確認してください。snippet・未読・不完全な履歴だけでは判断しません。',
  '根拠確認済みの材料だけをorchimera-dot-planningへ渡し、fyiなら何も作らず、本人判断ならNeeds you、外部待ちならWaiting、担当する仕事ならIn progressの公式Bot Itemへ反映してください。itemAction=add_then_setならItemを作成後に指定状態へ設定します。既存Itemはリンクや題名で重複確認し、expected-versionを使って更新してください。',
  '送信・返信・既読化・本人の記憶変更はしません。本人が今知る必要がある変化、判断待ち、失敗、期限だけを短く知らせ、該当がなければ最終メッセージをNO_REPLYだけにして終えてください。'
].join('\n')

const trackingPrompt = [
  '公式Bot Itemsの追跡チェックです。本人からの新しい依頼ではありません。',
  'Needs you、In progress、Waiting、PlannedのItemとactivityを読み、リンク済みworker・automation・PRの現在の状態を確認してください。orchimera-dot-planningで次の状態案を作ってから更新します。',
  'workerがworkingまたはunverifiableなら終了扱いしません。workerが終わってもdone-meansを根拠で満たすまではDoneにせず、同じworkerを続行できるなら続行し、できなければItemへ状況を記録して追跡を続けます。外部待ちはWaiting、本人判断は選択肢と推奨案つきNeeds youにします。',
  'Itemのactivityに変化を残し、本人が今対応すべきことだけ知らせます。変化も判断待ちもなければ最終メッセージをNO_REPLYだけにして終えてください。'
].join('\n')

const desired = [
  {
    name: 'dot 先回りチェック',
    schedule: '0 7-22 * * *',
    prompt: proactivePrompt
  },
  {
    name: 'dot 案件・担当追跡',
    schedule: '*/30 * * * *',
    prompt: trackingPrompt
  }
]

const listedAutomations = json(['automations', 'list'])
const automations = listedAutomations.automations ?? []
const changes = []

if (!existingTool && !inheritedTool) {
  changes.push({ kind: 'add-tool', name: 'orchimera-dot-planning', command: toolCommand })
  run(['bot', 'tools', 'add', toolCommand, '--name', 'orchimera-dot-planning', '--bot', botName], {
    mutate: true
  })
}

for (const spec of desired) {
  const matches = automations.filter(
    (entry) => entry.name === spec.name && entry.bot?.botId === bot.id
  )
  if (matches.length > 1) throw new Error(`Multiple automations named ${JSON.stringify(spec.name)}; refusing to guess.`)
  const current = matches[0]
  if (!current) {
    changes.push({ kind: 'create-automation', ...spec, timezone })
    run(
      [
        'automations',
        'create',
        '--name', spec.name,
        '--bot', botName,
        '--trigger', spec.schedule,
        '--timezone', timezone,
        '--prompt', spec.prompt,
        '--runs-in', 'chat',
        '--results-to', 'chat',
        '--enabled'
      ],
      { mutate: true }
    )
    continue
  }

  const shown = json(['automations', 'show', current.id])
  const automation = shown.automation ?? shown
  const schedule = automation.rrule ?? automation.schedule
  const same =
    automation.prompt === spec.prompt &&
    schedule === spec.schedule &&
    automation.timezone === timezone &&
    automation.enabled === true &&
    automation.bot?.runsIn === 'chat' &&
    automation.bot?.resultsTo === 'chat'
  if (!same) {
    changes.push({ kind: 'update-automation', id: current.id, ...spec, timezone })
    run(
      [
        'automations',
        'edit', current.id,
        '--name', spec.name,
        '--trigger', spec.schedule,
        '--timezone', timezone,
        '--prompt', spec.prompt,
        '--runs-in', 'chat',
        '--results-to', 'chat',
        '--enabled'
      ],
      { mutate: true }
    )
  }
}

console.log(JSON.stringify({ mode: apply ? 'applied' : 'plan', bot: botName, changes }, null, 2))
