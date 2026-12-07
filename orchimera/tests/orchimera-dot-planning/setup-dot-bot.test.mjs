import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const setup = fileURLToPath(new URL('../../scripts/setup-dot-bot.mjs', import.meta.url))
// A throwaway .app shape: the script only checks that its executable exists.
const officialApp = join(mkdtempSync(join(tmpdir(), 'setup-dot-bot-app-')), 'orca-app-fixture')
mkdirSync(join(officialApp, 'Contents', 'MacOS'), { recursive: true })
writeFileSync(join(officialApp, 'Contents', 'MacOS', 'Orca'), '')

const fakeOrca = `#!/usr/bin/env node
const fs = require('node:fs')
const statePath = process.env.FAKE_ORCA_STATE
const args = process.argv.slice(2)
const json = args.includes('--json')
const clean = args.filter((arg) => arg !== '--json')
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
  : { bots: [{ id: 'bot-1', name: 'dot' }], tools: [], automations: [], mutations: 0 }
const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2))
const value = (flag) => clean[clean.indexOf(flag) + 1]
const out = (result) => console.log(json ? JSON.stringify({ ok: true, result }) : 'ok')
if (clean[0] === 'bot' && clean[1] === 'list') out({ bots: state.bots })
else if (clean[0] === 'bot' && clean[1] === 'tools' && clean.length === 4) out({ own: state.tools, inherited: [], agent: 'codex' })
else if (clean[0] === 'bot' && clean[1] === 'tools' && clean[2] === 'add') {
  state.tools.push({ name: value('--name'), detail: clean[3] }); state.mutations++; save(); out({ tool: state.tools.at(-1) })
} else if (clean[0] === 'automations' && clean[1] === 'list') out({ automations: state.automations.map(({ prompt, ...row }) => row) })
else if (clean[0] === 'automations' && clean[1] === 'show') {
  const automation = state.automations.find((entry) => entry.id === clean[2]); out({ automation })
} else if (clean[0] === 'automations' && clean[1] === 'create') {
  const automation = { id: 'auto-' + (state.automations.length + 1), name: value('--name'), prompt: value('--prompt'), rrule: value('--trigger'), timezone: value('--timezone'), enabled: clean.includes('--enabled'), bot: { botId: 'bot-1', runsIn: value('--runs-in'), resultsTo: value('--results-to') } }
  state.automations.push(automation); state.mutations++; save(); out({ automation })
} else if (clean[0] === 'automations' && clean[1] === 'edit') {
  const automation = state.automations.find((entry) => entry.id === clean[2]); Object.assign(automation, { name: value('--name'), prompt: value('--prompt'), rrule: value('--trigger'), timezone: value('--timezone'), enabled: clean.includes('--enabled'), bot: { botId: 'bot-1', runsIn: value('--runs-in'), resultsTo: value('--results-to') } }); state.mutations++; save(); out({ automation })
} else { console.error('unsupported ' + clean.join(' ')); process.exit(2) }
`

function invoke(fake, state, ...extra) {
  return spawnSync(process.execPath, [setup, '--orca', fake, '--app', officialApp, '--timezone', 'Asia/Tokyo', ...extra], {
    encoding: 'utf8',
    env: { ...process.env, HOME: join(tmpdir(), 'unused-home'), FAKE_ORCA_STATE: state }
  })
}

test('setup plans by default, applies once, then becomes a no-op', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orchimera-dot-setup-'))
  const fake = join(dir, 'orca')
  const state = join(dir, 'state.json')
  writeFileSync(fake, fakeOrca)
  writeFileSync(
    state,
    JSON.stringify({ bots: [{ id: 'bot-1', name: 'dot' }], tools: [], automations: [], mutations: 0 })
  )
  chmodSync(fake, 0o755)
  try {
    const planned = invoke(fake, state)
    assert.equal(planned.status, 0, planned.stderr)
    assert.deepEqual(JSON.parse(planned.stdout).changes.map((entry) => entry.kind), [
      'add-tool',
      'create-automation',
      'create-automation'
    ])
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).mutations, 0)

    const applied = invoke(fake, state, '--apply')
    assert.equal(applied.status, 0, applied.stderr)
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).mutations, 3)

    const repeated = invoke(fake, state, '--apply')
    assert.equal(repeated.status, 0, repeated.stderr)
    assert.deepEqual(JSON.parse(repeated.stdout).changes, [])
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).mutations, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
