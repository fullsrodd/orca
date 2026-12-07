// Resolving the known chathub definition from a config file: temp files only (the owner's
// ~/.claude.json is never read). Marker values stand in for secrets and must never show.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inspect } from 'node:util'
import { resolveChathubLaunch } from '../../plugins/orchimera-taskgod/worker/chathub-launch.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'launch-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const file = (content) => {
  const path = join(root, `c${n++}.json`)
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
  return path
}
const SECRETS = ['MARKER-CMD-7f3a', 'MARKER-ARG-91c2', 'MARKER-ENV-55d0', 'MARKER-OTHER-SERVER-e1b4', 'MARKER-OTHER-FIELD-0a9c']

test('takes command, args and env of mcpServers.chathub only; they never show when printed or serialized', () => {
  const path = file({
    oauthAccount: { token: 'MARKER-OTHER-FIELD-0a9c' },
    mcpServers: {
      chathub: { command: '/bin/MARKER-CMD-7f3a', args: ['--x', 'MARKER-ARG-91c2'], env: { CHATHUB_TOKEN: 'MARKER-ENV-55d0' }, extra: 'MARKER-OTHER-FIELD-0a9c' },
      other: { command: 'MARKER-OTHER-SERVER-e1b4', env: { K: 'MARKER-OTHER-SERVER-e1b4' } }
    },
    projects: { '/x': { mcpServers: { chathub: { command: 'MARKER-OTHER-SERVER-e1b4' } } } }
  })
  const resolved = resolveChathubLaunch({ configPath: path })
  assert.equal(resolved.ok, true)
  const { launch } = resolved
  assert.equal(launch.command, '/bin/MARKER-CMD-7f3a')
  assert.deepEqual([...launch.args], ['--x', 'MARKER-ARG-91c2'])
  assert.deepEqual({ ...launch.env }, { CHATHUB_TOKEN: 'MARKER-ENV-55d0' })
  assert.equal('extra' in launch, false)
  // Printed, logged or saved: nothing of it.
  for (const shown of [JSON.stringify(resolved), inspect(resolved, { depth: 10, showHidden: false }), String(launch), Object.keys(launch).join(',')]) {
    for (const secret of SECRETS) assert.equal(shown.includes(secret), false, `${secret} in ${shown}`)
  }
  assert.deepEqual(JSON.parse(JSON.stringify(launch)), { chathub: 'stdio', args: 2, envKeys: 1 })
  assert.equal(Object.isFrozen(launch), true)
})

test('not configured, with a reason that quotes nothing', () => {
  const cases = [
    [join(root, 'missing.json'), 'config_unavailable'],
    [file('{ "mcpServers": { "chathub": MARKER-ENV-55d0 '), 'config_invalid'],
    [file({}), 'chathub_not_configured'],
    [file({ mcpServers: { other: { command: 'MARKER-OTHER-SERVER-e1b4' } } }), 'chathub_not_configured'],
    [file({ projects: { '/x': { mcpServers: { chathub: { command: 'x' } } } } }), 'chathub_not_configured'],
    [file({ mcpServers: { chathub: { url: 'https://MARKER-ARG-91c2.invalid/mcp', headers: { A: 'MARKER-ENV-55d0' } } } }), 'chathub_not_stdio'],
    [file({ mcpServers: { chathub: { type: 'http', command: 'x' } } }), 'chathub_not_stdio'],
    [file({ mcpServers: { chathub: { args: ['MARKER-ARG-91c2'] } } }), 'chathub_not_stdio'],
    [file({ mcpServers: { chathub: { command: 'x', disabled: true } } }), 'chathub_disabled'],
    [file({ mcpServers: { chathub: { command: 'x', enabled: false } } }), 'chathub_disabled'],
    [file({ mcpServers: { chathub: { command: 'x', args: [1] } } }), 'chathub_definition_invalid'],
    [file({ mcpServers: { chathub: { command: 'x', env: { A: 1, B: 'MARKER-ENV-55d0' } } } }), 'chathub_definition_invalid'],
    [file({ mcpServers: [] }), 'chathub_not_configured']
  ]
  for (const [path, reason] of cases) {
    const resolved = resolveChathubLaunch({ configPath: path })
    assert.deepEqual(resolved, { ok: false, reason }, path)
    for (const secret of SECRETS) assert.equal(JSON.stringify(resolved).includes(secret), false)
  }
  // An explicit stdio type is fine.
  assert.equal(resolveChathubLaunch({ configPath: file({ mcpServers: { chathub: { type: 'stdio', command: 'x' } } }) }).ok, true)
})

test('an oversized config is refused unread', () => {
  const path = join(root, 'big.json')
  writeFileSync(path, ' '.repeat(2 * 1024 * 1024 + 1))
  assert.deepEqual(resolveChathubLaunch({ configPath: path }), { ok: false, reason: 'config_too_large' })
})
