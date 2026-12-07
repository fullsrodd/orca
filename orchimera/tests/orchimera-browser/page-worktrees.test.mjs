// Tab ↔ workspace links survive a worker restart (CHR-12): a temp profile folder and a fake Chrome
// (a fake extension connection fed straight into the real relay service). No Chrome, no socket, no
// real profile. TEST_TMPDIR picks where the temp folders live.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as nodeFs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { ChromeRelayService } from '../../plugins/orchimera-browser/worker/chrome/service.mjs'
import { ChromeCommands } from '../../plugins/orchimera-browser/worker/chrome/commands.mjs'
import {
  MAX_PAGES,
  MAX_WORKTREE_ID,
  PAGE_WORKTREES_FILE,
  PageWorktrees,
  pageWorktreesPath
} from '../../plugins/orchimera-browser/worker/chrome/page-worktrees.mjs'
import { builtInControlPath } from '../../plugins/orchimera-browser/worker/built-in-control.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'page-worktrees-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
const fileIn = () => pageWorktreesPath({ ORCA_USER_DATA_PATH: join(root, `profile-${counter++}`) })
const readPages = (path) => JSON.parse(readFileSync(path, 'utf8')).pages

/** The extension's side of one connection: says hello with its tabs, opens tabs on request. */
class FakeConnection {
  constructor(profileKey, tabs) {
    this.hello = { profileKey, profileName: 'Test', extensionVersion: '1.0.0', tabs: tabs.map((tab) => ({ tab, url: `https://example.test/${tab}`, title: `t${tab}` })) }
    this.capabilities = []
    this.nextTab = 100
    this.closed = false
  }
  async request(fields) {
    if (fields.op === 'tab.open') return { tab: this.nextTab++, url: fields.url, title: '' }
    return {}
  }
  send() {}
  close() {
    this.closed = true
  }
}

/** One worker run: a relay service, the commands on top, and a fake Chrome profile that connects. */
function worker(path) {
  const service = new ChromeRelayService({ rejoinWindowMs: 60_000 })
  const announced = []
  const commands = new ChromeCommands({
    service,
    productionSites: () => [],
    pageWorktreesPath: path,
    announce: (event) => announced.push(event),
    waiting: (event) => announced.push(event),
    groupLabel: async () => undefined
  })
  const connect = (profileKey, tabs) => {
    const connection = new FakeConnection(profileKey, tabs)
    service.handleHello(connection, connection.hello)
    return connection
  }
  const linkOf = (id) => commands.pages().find((p) => p.browserPageId === id)?.worktreeId
  const stop = () => service.stop()
  return { service, commands, connect, linkOf, announced, stop }
}

test('the file sits next to the built-in stop state; an unnamed profile gives null', () => {
  const env = { ORCA_USER_DATA_PATH: '/p/ud' }
  assert.equal(pageWorktreesPath(env), '/p/ud/plugins-data/local.orchimera-browser/page-worktrees.json')
  assert.equal(dirname(pageWorktreesPath(env)), dirname(builtInControlPath(env)))
  assert.equal(pageWorktreesPath({}, { platform: 'win32', home: 'C:/x' }), null)
  assert.equal(pageWorktreesPath(env, { key: null }), null)
})

test('a link made by open and by claim survives a restart, and the tab list shows it', async () => {
  const path = fileIn()
  const first = worker(path)
  first.connect('p1', [1, 2])
  const opened = await first.commands.open({ url: 'https://example.test/new', worktreeId: 'wt-open' })
  await first.commands.claim('chrome:p1:1', 'wt-claim')
  assert.deepEqual(readPages(path), { [opened.browserPageId]: 'wt-open', 'chrome:p1:1': 'wt-claim' })
  first.stop()

  // Chrome kept its tabs (and their ids) while the worker was down.
  const second = worker(path)
  assert.equal(second.commands.worktrees.get('chrome:p1:1'), 'wt-claim', 'read back before Chrome reconnects')
  second.connect('p1', [1, 2, 100])
  assert.equal(second.linkOf('chrome:p1:1'), 'wt-claim')
  assert.equal(second.linkOf(opened.browserPageId), 'wt-open')
  assert.equal(second.linkOf('chrome:p1:2'), null)
  // A handoff after the restart still names the tab's conversation to the host.
  second.commands.handOver('chrome:p1:1', 'ログインしてください', 'note')
  assert.equal(second.announced.at(-1).worktreeId, 'wt-claim')
  second.stop()
})

test('a tab closed while the worker runs drops its link from the file', async () => {
  const path = fileIn()
  const run = worker(path)
  run.connect('p1', [1, 2])
  await run.commands.claim('chrome:p1:1', 'wt-a')
  await run.commands.claim('chrome:p1:2', 'wt-b')
  run.service.handleMessage(run.service.connectionOf('p1'), { type: 'tab.removed', tab: 1, why: 'closed' })
  assert.deepEqual(readPages(path), { 'chrome:p1:2': 'wt-b' })
  assert.equal(run.linkOf('chrome:p1:2'), 'wt-b')
  run.stop()
})

test('tabs closed between runs are dropped when their profile first reports its tabs; other profiles keep theirs', async () => {
  const path = fileIn()
  const first = worker(path)
  first.connect('p1', [1, 2])
  first.connect('p2', [7])
  await first.commands.claim('chrome:p1:1', 'wt-a')
  await first.commands.claim('chrome:p1:2', 'wt-b')
  await first.commands.claim('chrome:p2:7', 'wt-c')
  first.stop()

  const second = worker(path)
  second.connect('p1', [2])
  assert.deepEqual(readPages(path), { 'chrome:p1:2': 'wt-b', 'chrome:p2:7': 'wt-c' }, 'p2 has not reported yet')
  assert.equal(second.linkOf('chrome:p1:2'), 'wt-b')
  second.connect('p2', [])
  assert.deepEqual(readPages(path), { 'chrome:p1:2': 'wt-b' })
  second.stop()
})

test('only the first tab list of a connection is matched; later tabs keep their links', async () => {
  const path = fileIn()
  const run = worker(path)
  run.connect('p1', [1])
  await run.commands.claim('chrome:p1:1', 'wt-a')
  // A link the person's agent made for a tab Chrome then adds: later lists do not wipe it.
  run.commands.worktrees.set('chrome:p1:50', 'wt-later')
  run.service.handleMessage(run.service.connectionOf('p1'), { type: 'tab.added', tab: 9, url: 'https://example.test/9', title: '' })
  assert.equal(run.commands.worktrees.get('chrome:p1:50'), 'wt-later')
  run.stop()
})

test('at most 200 links: the oldest go first, and re-setting a link makes it the newest', () => {
  const path = fileIn()
  const store = new PageWorktrees(path)
  for (let i = 0; i < MAX_PAGES; i++) store.set(`chrome:p1:${i}`, `wt-${i}`)
  store.set('chrome:p1:0', 'wt-0-again')
  store.set('chrome:p1:999', 'wt-999')
  const pages = readPages(path)
  assert.equal(Object.keys(pages).length, MAX_PAGES)
  assert.equal(pages['chrome:p1:1'], undefined, 'the oldest is gone')
  assert.equal(pages['chrome:p1:0'], 'wt-0-again')
  assert.equal(pages['chrome:p1:999'], 'wt-999')
  assert.equal(new PageWorktrees(path).size, MAX_PAGES)
})

test('a bad page id, an empty or too long worktree id, or a non-string is dropped on load', () => {
  const path = fileIn()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({
      pages: {
        'chrome:p1:1': 'wt-ok',
        'chrome:p1:2': 'x'.repeat(MAX_WORKTREE_ID),
        'chrome:p1:3': 'x'.repeat(MAX_WORKTREE_ID + 1),
        'chrome:p1:4': '',
        'chrome:p1:5': 5,
        'chrome:bad key:1': 'wt-bad',
        'built-in:1': 'wt-bad',
        'chrome:p1:x': 'wt-bad'
      }
    })
  )
  const store = new PageWorktrees(path)
  assert.deepEqual([...store.worktrees.keys()], ['chrome:p1:1', 'chrome:p1:2'])
})

test('a damaged, odd or missing file starts empty, and the next link rewrites it', () => {
  for (const body of ['{not json', '[]', 'null', JSON.stringify({ pages: 'x' }), JSON.stringify({})]) {
    const path = fileIn()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, body)
    const store = new PageWorktrees(path)
    assert.equal(store.size, 0, body)
    store.set('chrome:p1:1', 'wt')
    assert.deepEqual(readPages(path), { 'chrome:p1:1': 'wt' })
  }
  const missing = fileIn()
  assert.equal(new PageWorktrees(missing).size, 0)
  assert.equal(existsSync(missing), false, 'loading writes nothing')
})

test('saving writes a temp file then renames it over the file; nothing is left behind', () => {
  const path = fileIn()
  const calls = []
  const fs = {
    ...nodeFs,
    writeFileSync: (...args) => {
      calls.push(['write', args[0], args[2]?.mode])
      return nodeFs.writeFileSync(...args)
    },
    renameSync: (from, to) => {
      calls.push(['rename', from, to])
      return nodeFs.renameSync(from, to)
    }
  }
  const store = new PageWorktrees(path, fs)
  store.set('chrome:p1:1', 'wt')
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], 'write')
  assert.notEqual(calls[0][1], path)
  assert.equal(calls[0][2], 0o600)
  assert.deepEqual(calls[1], ['rename', calls[0][1], path])
  assert.deepEqual(readdirSync(dirname(path)), [PAGE_WORKTREES_FILE])
})

test('a failed save keeps the link in memory, leaves no temp file and throws nothing', () => {
  const path = fileIn()
  const fs = { ...nodeFs, renameSync: () => { throw new Error('disk full') } }
  const store = new PageWorktrees(path, fs)
  store.set('chrome:p1:1', 'wt')
  assert.equal(store.get('chrome:p1:1'), 'wt')
  assert.deepEqual(readdirSync(dirname(path)), [])
})

test('the same value, or deleting what is not there, writes nothing', () => {
  const path = fileIn()
  let writes = 0
  const fs = { ...nodeFs, writeFileSync: (...args) => (writes++, nodeFs.writeFileSync(...args)) }
  const store = new PageWorktrees(path, fs)
  store.set('chrome:p1:1', 'wt')
  store.set('chrome:p1:1', 'wt')
  store.delete('chrome:p1:9')
  store.retainProfile('p1', new Set(['chrome:p1:1']))
  assert.equal(writes, 1)
  store.delete('chrome:p1:1')
  assert.equal(writes, 2)
})

test('with no file path the links live in memory only, and nothing throws', async () => {
  const run = worker(null)
  run.connect('p1', [1])
  await run.commands.claim('chrome:p1:1', 'wt')
  assert.equal(run.linkOf('chrome:p1:1'), 'wt')
  run.service.handleMessage(run.service.connectionOf('p1'), { type: 'tab.removed', tab: 1, why: 'closed' })
  assert.equal(run.commands.worktrees.size, 0)
  run.stop()
  // Commands built without the option (as other tests do) behave the same.
  assert.equal(new PageWorktrees().filePath, null)
})

test('an unreadable path does not stop the commands from starting', () => {
  const blocker = join(root, `blocker-${counter++}`)
  writeFileSync(blocker, 'a file where a folder should be')
  const path = join(blocker, 'plugins-data', 'k', PAGE_WORKTREES_FILE)
  const run = worker(path)
  run.connect('p1', [1])
  run.commands.worktrees.set('chrome:p1:1', 'wt')
  assert.equal(run.linkOf('chrome:p1:1'), 'wt')
  run.stop()
})

test('the worktree id is not written to the worker log or the handoff notice', async () => {
  const path = fileIn()
  const logs = []
  const service = new ChromeRelayService({ log: (m) => logs.push(m), rejoinWindowMs: 60_000 })
  const announced = []
  const commands = new ChromeCommands({ service, productionSites: () => [], pageWorktreesPath: path, announce: (e) => announced.push(e) })
  const connection = new FakeConnection('p1', [1])
  service.handleHello(connection, connection.hello)
  await commands.claim('chrome:p1:1', 'wt-secret-conversation')
  commands.handOver('chrome:p1:1', 'ログインしてください', 'note')
  assert.ok(!logs.join('\n').includes('wt-secret-conversation'))
  assert.ok(!announced[0].reason.includes('wt-secret-conversation'))
  service.stop()
})
