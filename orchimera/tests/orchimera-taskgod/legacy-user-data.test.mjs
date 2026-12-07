// Where the old Orchimera app's data is looked for, per platform, with injected platform, env and
// home, and the two readers on temp folders only (never the owner's real old data).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, userInfo } from 'node:os'
import { legacyUserDataPath, LEGACY_APP_NAME, LEGACY_OVERRIDE_ENV } from '../../plugins/orchimera-taskgod/shared/legacy-user-data.mjs'
import { ORCHIMERA_USER_DATA, readOrchimeraComputerId, readOrchimeraTaskGodConfig } from '../../plugins/orchimera-taskgod/worker/taskgod-client.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'legacy-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

test('macOS: the same folder as before (Library/Application Support/Claudex Orca under the account home)', () => {
  assert.equal(LEGACY_APP_NAME, 'Claudex Orca')
  assert.equal(legacyUserDataPath({}, { platform: 'darwin', home: '/Users/x' }), '/Users/x/Library/Application Support/Claudex Orca')
  // The default home is the account's (as the old fixed path used), not $HOME.
  assert.equal(legacyUserDataPath({ HOME: '/elsewhere' }, { platform: 'darwin' }), join(userInfo().homedir, 'Library', 'Application Support', 'Claudex Orca'))
  if (process.platform === 'darwin' && !process.env[LEGACY_OVERRIDE_ENV]) {
    assert.equal(ORCHIMERA_USER_DATA, join(userInfo().homedir, 'Library', 'Application Support', 'Claudex Orca'))
  }
})

test('Linux: $XDG_CONFIG_HOME, else ~/.config', () => {
  assert.equal(legacyUserDataPath({ XDG_CONFIG_HOME: '/cfg' }, { platform: 'linux', home: '/home/x' }), '/cfg/Claudex Orca')
  assert.equal(legacyUserDataPath({}, { platform: 'linux', home: '/home/x' }), '/home/x/.config/Claudex Orca')
  assert.equal(legacyUserDataPath({ XDG_CONFIG_HOME: '' }, { platform: 'freebsd', home: '/home/x' }), '/home/x/.config/Claudex Orca')
})

test('Windows: %APPDATA%, and nothing (null, no error) without it', () => {
  assert.equal(legacyUserDataPath({ APPDATA: 'C:/Users/x/AppData/Roaming' }, { platform: 'win32', home: 'C:/Users/x' }), join('C:/Users/x/AppData/Roaming', 'Claudex Orca'))
  assert.equal(legacyUserDataPath({}, { platform: 'win32', home: 'C:/Users/x' }), null)
  assert.equal(legacyUserDataPath({ APPDATA: '' }, { platform: 'win32', home: 'C:/Users/x' }), null)
})

test('only ORCHIMERA_LEGACY_USER_DATA overrides; the new Orca’s ORCA_USER_DATA_PATH is never used', () => {
  assert.equal(LEGACY_OVERRIDE_ENV, 'ORCHIMERA_LEGACY_USER_DATA')
  for (const platform of ['darwin', 'linux', 'win32']) {
    assert.equal(legacyUserDataPath({ ORCHIMERA_LEGACY_USER_DATA: '/old/data' }, { platform, home: '/h' }), '/old/data')
  }
  assert.equal(legacyUserDataPath({ ORCA_USER_DATA_PATH: '/new/orca' }, { platform: 'darwin', home: '/Users/x' }), '/Users/x/Library/Application Support/Claudex Orca')
  assert.equal(legacyUserDataPath({ ORCA_USER_DATA_PATH: '/new/orca' }, { platform: 'linux', home: '/home/x' }), '/home/x/.config/Claudex Orca')
  assert.equal(legacyUserDataPath({ ORCA_USER_DATA_PATH: 'C:/new' }, { platform: 'win32', home: 'C:/x' }), null)
})

function folder(files) {
  const dir = mkdtempSync(join(root, 'ud-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}

test('the readers take the folder they are given: valid files import, missing or broken ones give null', () => {
  const tokenDir = mkdtempSync(join(root, 'tok-'))
  writeFileSync(join(tokenDir, 'token'), 'tg_from_file\n')
  const good = folder({
    'dot-taskgod.json': JSON.stringify({ api: 'https://taskgod.example', tokenFile: join(tokenDir, 'token') }),
    'dot-link.json': JSON.stringify({ computerId: 'computer-123' })
  })
  assert.deepEqual(readOrchimeraTaskGodConfig(good), { api: 'https://taskgod.example', web: 'https://taskgod.vercel.app', token: 'tg_from_file' })
  assert.equal(readOrchimeraComputerId(good), 'computer-123')
  const inline = folder({ 'dot-taskgod.json': JSON.stringify({ api: 'https://a.example', web: 'https://w.example', token: 'tg_inline' }) })
  assert.deepEqual(readOrchimeraTaskGodConfig(inline), { api: 'https://a.example', web: 'https://w.example', token: 'tg_inline' })
  const empty = folder({})
  assert.equal(readOrchimeraTaskGodConfig(empty), null)
  assert.equal(readOrchimeraComputerId(empty), null)
  const broken = folder({ 'dot-taskgod.json': '{broken', 'dot-link.json': 'not json' })
  assert.equal(readOrchimeraTaskGodConfig(broken), null)
  assert.equal(readOrchimeraComputerId(broken), null)
  const noToken = folder({ 'dot-taskgod.json': JSON.stringify({ api: 'https://a.example', tokenFile: join(root, 'missing-token') }) })
  assert.equal(readOrchimeraTaskGodConfig(noToken), null)
  // No folder at all (Windows without APPDATA): nothing, no error.
  assert.equal(readOrchimeraTaskGodConfig(null), null)
  assert.equal(readOrchimeraComputerId(null), null)
})
