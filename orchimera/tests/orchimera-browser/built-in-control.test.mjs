// The person's stop for AI actions in the built-in browser: two plugin commands, one state file in
// the profile, read by every MCP server before it sends anything to the built-in browser.
// Fake CLI, fake relay, a temp profile and temp sockets (ORCHIMERA_RUN_DIR, relative to a temp cwd)
// only: no Orca, no real worker, no real profile. TEST_TMPDIR picks where the temp folders live.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'built-in-control-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
// Sockets for the activate() test: short relative names under a temp cwd (sun_path limit).
const REPO = fileURLToPath(new URL('../../', import.meta.url))
process.chdir(root)
process.env.ORCHIMERA_RUN_DIR = 'run'
// The default tools would run this CLI: it must never be reached here.
process.env.ORCHIMERA_ORCA_CLI = '/usr/bin/false'

const control = await import('../../plugins/orchimera-browser/worker/built-in-control.mjs')
const { createTools } = await import('../../plugins/orchimera-browser/mcp/tools.mjs')
const worker = await import('../../plugins/orchimera-browser/worker/main.mjs')
const { lazyProductionSites } = await import('../../plugins/orchimera-browser/mcp/built-in-guard.mjs')
const { createProductionSites, PRODUCTION_SITES_FILE } = await import('../../plugins/orchimera-browser/worker/chrome/production-sites.mjs')
const { builtInControlPath, cliUserDataPath, pluginKey, readBuiltInControl, registerBuiltInControl, writeBuiltInControl, PAUSE_COMMAND, RESUME_COMMAND } = control

const PLUGIN_DIR = new URL('../../plugins/orchimera-browser/', import.meta.url)

let counter = 0
function profile() {
  const dir = join(root, `profile-${counter++}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PRODUCTION_SITES_FILE), JSON.stringify({ sites: [] }))
  return { dir, path: builtInControlPath({ ORCA_USER_DATA_PATH: dir }) }
}
const sitesOf = (dir) => lazyProductionSites(() => createProductionSites({ env: { ORCA_USER_DATA_PATH: dir }, setIntervalFn: () => null }))

/** The plugin host's side of commands: register, then invoke by id. */
function fakeOrca() {
  const commands = new Map()
  const bar = []
  return {
    commands: { register: (id, handler) => commands.set(id, handler) },
    host: {
      call: async (method, params) => {
        if (method === 'statusBar.update') bar.push(params)
        if (method === 'workspace.list') return { workspaces: [] }
        return {}
      }
    },
    log: () => {},
    invoke: (id) => commands.get(id)({}, { signal: new AbortController().signal }),
    registered: () => [...commands.keys()],
    bar
  }
}

function fakeCli() {
  const calls = []
  const run = async (args) => {
    calls.push(args)
    switch (args[0]) {
      case 'snapshot':
        return { browserPageId: 'p1', url: 'https://shop.example.com/', title: 'Shop', snapshot: '- button "次へ" [ref=e1]', refs: [{ ref: 'e1', role: 'button', name: '次へ' }] }
      case 'screenshot':
        return { data: 'AAAA', format: 'jpeg' }
      case 'get':
        return args.includes('url') ? { url: 'https://shop.example.com/' } : args.includes('title') ? { title: 'Shop' } : { text: '次へ' }
      case 'eval':
        return { result: 'false' }
      case 'tab':
        return args[1] === 'create' ? { browserPageId: 'p2' } : { tabs: [{ browserPageId: 'p1', url: 'https://shop.example.com/', title: 'Shop' }] }
      default:
        return { ok: true }
    }
  }
  return { calls, run, names: () => calls.map((c) => c[0]) }
}

function mcp(prof, { cli = fakeCli(), relay, handoffTiming } = {}) {
  const workerCalls = []
  const relayCalls = []
  const tools = Object.fromEntries(
    createTools({
      runOrca: cli.run,
      worktreeArgs: () => [],
      productionSites: sitesOf(prof.dir),
      builtInControlPath: prof.path,
      askWorker: async (request) => {
        workerCalls.push(request)
        return { ok: true, chrome: false }
      },
      askChrome:
        relay ??
        (async (method, params) => {
          relayCalls.push({ method, params })
          return method === 'pages' ? [] : {}
        }),
      handoffTiming
    }).map((t) => [t.name, t])
  )
  return { cli, tools, workerCalls, relayCalls, call: (name, args = {}) => tools[name].run({ browserPageId: 'p1', ...args }) }
}

const ACTIONS = [
  ['navigate', { url: 'https://shop.example.com/next' }],
  ['back', {}],
  ['snapshot', {}],
  ['screenshot', {}],
  ['click', { element: 'e1' }],
  ['fill', { element: 'e1', value: 'x' }],
  ['type', { text: 'x' }],
  ['select', { element: 'e1', value: 'a' }],
  ['check', { element: 'e1' }],
  ['scroll', { direction: 'down' }],
  ['press', { key: 'Enter' }],
  ['wait', { text: 'done' }],
  ['open', { url: 'https://shop.example.com/', browser: 'built-in' }],
  ['close', {}]
]

const paused = (error) => {
  assert.equal(error.code, 'browser_automation_paused')
  assert.match(error.message, /再開されるまで待ってください/)
  assert.doesNotMatch(error.message, /どのAIも/)
  return true
}

// Commands and manifest ---------------------------------------------------------------------------
test('both manifests declare the two commands the worker registers', () => {
  for (const file of ['orca-plugin.template.json', 'orca-plugin.json'].filter((f) => existsSync(new URL(f, PLUGIN_DIR)))) {
    const manifest = JSON.parse(readFileSync(new URL(file, PLUGIN_DIR), 'utf8'))
    const ids = manifest.contributes.commands.map((c) => c.id)
    assert.deepEqual(ids, [PAUSE_COMMAND, RESUME_COMMAND], file)
    for (const c of manifest.contributes.commands) assert.match(c.title, /内蔵ブラウザのAI操作/)
    // Nothing promises who may run them: the host does not say (see built-in-control.mjs).
    assert.doesNotMatch(JSON.stringify(manifest.contributes.commands), /本人専用|本人だけ/)
  }
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: profile().path })
  assert.deepEqual(orca.registered(), [PAUSE_COMMAND, RESUME_COMMAND])
})

test('the state file sits in the host’s data folder for this plugin, in the profile the CLI reaches', () => {
  assert.equal(pluginKey(), 'local.orchimera-browser')
  assert.equal(pluginKey(() => JSON.stringify({ id: 'orchimera-browser', publisher: 'walkers' })), 'walkers.orchimera-browser')
  assert.equal(pluginKey(() => '{broken'), null)
  // Orca v1.4.287 getDefaultUserDataPath: ORCA_USER_DATA_PATH, else the platform's `orca` folder.
  assert.equal(cliUserDataPath({ ORCA_USER_DATA_PATH: '/p/ud' }), '/p/ud')
  assert.equal(cliUserDataPath({}, { platform: 'darwin', home: '/Users/x' }), '/Users/x/Library/Application Support/orca')
  assert.equal(cliUserDataPath({}, { platform: 'linux', home: '/home/x' }), '/home/x/.config/orca')
  assert.equal(cliUserDataPath({ XDG_CONFIG_HOME: '/cfg' }, { platform: 'linux', home: '/home/x' }), '/cfg/orca')
  assert.equal(cliUserDataPath({ APPDATA: 'C:/AppData' }, { platform: 'win32', home: 'C:/x' }), join('C:/AppData', 'orca'))
  assert.equal(cliUserDataPath({}, { platform: 'win32', home: 'C:/x' }), null)
  assert.equal(builtInControlPath({ ORCA_USER_DATA_PATH: '/p/ud' }), '/p/ud/plugins-data/local.orchimera-browser/built-in-control.json')
  assert.equal(builtInControlPath({}, { platform: 'win32', home: 'C:/x' }), null)
  assert.equal(builtInControlPath({ ORCA_USER_DATA_PATH: '/p/ud' }, { key: null }), null)
})

test('the commands write one state file inside the profile', async () => {
  const prof = profile()
  const orca = fakeOrca()
  let changes = 0
  registerBuiltInControl(orca, { path: prof.path, onChange: async () => changes++ })
  assert.deepEqual(readBuiltInControl(prof.path), { state: 'never' })
  assert.match(await orca.invoke(PAUSE_COMMAND), /止めました/)
  assert.equal(prof.path, join(prof.dir, 'plugins-data', 'local.orchimera-browser', 'built-in-control.json'))
  assert.equal(readBuiltInControl(prof.path).state, 'paused')
  assert.equal(statSync(prof.path).mode & 0o777, 0o600)
  await orca.invoke(RESUME_COMMAND)
  assert.deepEqual(readBuiltInControl(prof.path), { state: 'running' })
  assert.equal(changes, 2)
})

test('without a profile the commands refuse and write nothing', async () => {
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: null })
  await assert.rejects(orca.invoke(PAUSE_COMMAND), /プロファイルの場所が分からない/)
  await assert.rejects(orca.invoke(RESUME_COMMAND), /プロファイルの場所が分からない/)
})

test('the real tools read the stop of the profile their CLI reaches, and stop when it cannot be named', async () => {
  const prof = profile()
  writeBuiltInControl(prof.path, true)
  const saved = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = prof.dir
  try {
    // No deps: the production wiring (server.mjs). The stop is found through the CLI's own rule.
    const real = Object.fromEntries(createTools().map((t) => [t.name, t]))
    await assert.rejects(real.snapshot.run({ browserPageId: 'p1' }), paused)
  } finally {
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
  }
  const cli = fakeCli()
  const unnamed = Object.fromEntries(createTools({ runOrca: cli.run, worktreeArgs: () => [], builtInControlResolver: () => null }).map((t) => [t.name, t]))
  await assert.rejects(unnamed.snapshot.run({ browserPageId: 'p1' }), (error) => {
    assert.equal(error.code, 'browser_automation_paused')
    assert.match(error.message, /決められないため、止まっている扱い/)
    return true
  })
  assert.deepEqual(cli.calls, [])
})

test('tools given a test CLI never read the environment’s profile', async () => {
  const prof = profile()
  writeBuiltInControl(prof.path, true)
  const saved = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = prof.dir
  try {
    const cli = fakeCli()
    const tools = Object.fromEntries(createTools({ runOrca: cli.run, worktreeArgs: () => [], productionSites: sitesOf(prof.dir) }).map((t) => [t.name, t]))
    await tools.snapshot.run({ browserPageId: 'p1' })
    assert.equal(cli.calls.length, 1)
  } finally {
    if (saved === undefined) delete process.env.ORCA_USER_DATA_PATH
    else process.env.ORCA_USER_DATA_PATH = saved
  }
})

test('the earlier browser tests pass with a stopped profile in ORCA_USER_DATA_PATH', () => {
  const prof = profile()
  writeBuiltInControl(prof.path, true)
  const files = ['built-in-guard.test.mjs', 'built-in-dialog.test.mjs', 'cancellation.test.mjs'].map((f) => join(REPO, 'tests', 'orchimera-browser', f))
  // A plain run of its own (not as a subtest of this one), with the stopped profile in its env.
  const { NODE_TEST_CONTEXT, ...env } = process.env
  const run = spawnSync(process.execPath, ['--test', ...files], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...env, ORCA_USER_DATA_PATH: prof.dir, TEST_TMPDIR: root, ORCHIMERA_RUN_DIR: join(root, 'unused-run') },
    timeout: 120_000
  })
  assert.equal(run.status, 0, run.stdout.slice(-2_000) + run.stderr.slice(-2_000))
  assert.match(run.stdout, /ℹ fail 0/)
})

// State file ---------------------------------------------------------------------------------------
test('a broken or unreadable state file counts as stopped; no file counts as never stopped', () => {
  const prof = profile()
  mkdirSync(dirname(prof.path), { recursive: true })
  for (const text of ['{broken', '[]', '{"version":1}', '{"version":2,"paused":false}', '{"version":1,"paused":"no"}']) {
    writeFileSync(prof.path, text)
    assert.equal(readBuiltInControl(prof.path).state, 'unreadable', text)
  }
  const denied = () => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' })
  }
  assert.equal(readBuiltInControl(prof.path, denied).state, 'unreadable')
  assert.equal(readBuiltInControl(join(prof.dir, 'missing.json')).state, 'never')
})

// MCP built-in route -------------------------------------------------------------------------------
test('while stopped, no built-in action or read reaches the CLI; after resume they all do', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const m = mcp(prof)
  await orca.invoke(PAUSE_COMMAND)
  for (const [name, args] of ACTIONS) {
    await assert.rejects(m.call(name, args), paused, name)
  }
  assert.deepEqual(m.cli.calls, [])
  await orca.invoke(RESUME_COMMAND)
  for (const [name, args] of ACTIONS) {
    await m.call(name, args)
  }
  assert.deepEqual(
    [...new Set(m.cli.names())].sort(),
    ['back', 'check', 'click', 'eval', 'fill', 'get', 'goto', 'keypress', 'screenshot', 'scroll', 'select', 'snapshot', 'tab', 'type', 'wait'].sort()
  )
})

test('a broken state file stops the built-in route; a missing one does not', async () => {
  const prof = profile()
  const m = mcp(prof)
  await m.call('snapshot')
  assert.equal(m.cli.calls.length, 1)
  mkdirSync(dirname(prof.path), { recursive: true })
  writeFileSync(prof.path, '{"version":1,"paused":')
  await assert.rejects(m.call('snapshot'), (error) => {
    assert.equal(error.code, 'browser_automation_paused')
    assert.match(error.message, /読めないため、止まっている扱い/)
    return true
  })
  assert.equal(m.cli.calls.length, 1)
})

test('a stop that arrives during a click’s page check keeps the click from being sent', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const cli = fakeCli()
  let release
  const held = new Promise((resolve) => (release = resolve))
  const run = async (args) => {
    if (args[0] === 'get' && args.includes('url')) {
      cli.calls.push(args)
      await held
      return { url: 'https://shop.example.com/' }
    }
    return cli.run(args)
  }
  const m = mcp(prof, { cli: { ...cli, run } })
  const clicking = m.call('click', { element: '#next' })
  while (!cli.calls.length) await new Promise((resolve) => setImmediate(resolve))
  await orca.invoke(PAUSE_COMMAND)
  release()
  await assert.rejects(clicking, paused)
  assert.deepEqual(cli.names(), ['get'])
})

test('every MCP server of the profile sees the same stop at once', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const first = mcp(prof)
  const second = mcp(prof)
  const other = mcp(profile())
  await orca.invoke(PAUSE_COMMAND)
  await assert.rejects(first.call('snapshot'), paused)
  await assert.rejects(second.call('click', { element: 'e1' }), paused)
  // Another profile (an isolated instance) is not stopped by this one.
  await other.call('snapshot')
  assert.equal(other.cli.calls.length, 1)
  await orca.invoke(RESUME_COMMAND)
  await first.call('snapshot')
  await second.call('snapshot')
  assert.equal(first.cli.calls.length + second.cli.calls.length, 2)
})

test('pages and handoff still work while stopped, and handoff never lifts the stop', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const m = mcp(prof, { handoffTiming: { pollMs: 5, settleMs: 10, waitMs: 60 } })
  await orca.invoke(PAUSE_COMMAND)
  const listed = await m.tools.pages.run({})
  assert.match(listed.content[0].text, /p1/)
  const handed = await m.tools.handoff.run({ browserPageId: 'p1', reason: 'ログインしてください' })
  assert.match(handed.content[0].text, /still_waiting|resumed|closed/)
  assert.deepEqual(m.workerCalls.map((r) => r.op), ['handoff'])
  // Only the person's watch commands ran: the tab list and the dialog check.
  assert.deepEqual([...new Set(m.cli.names())].sort(), ['get', 'tab'])
  assert.equal(readBuiltInControl(prof.path).state, 'paused')
  await assert.rejects(m.call('snapshot'), paused)
})

test('the Chrome route is not affected by the built-in stop', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const m = mcp(prof)
  await orca.invoke(PAUSE_COMMAND)
  await m.call('click', { browserPageId: 'chrome:p:3', element: 'e1' })
  await m.call('snapshot', { browserPageId: 'chrome:p:3' })
  assert.deepEqual(m.relayCalls.map((c) => c.method).filter((x) => x !== 'claim'), ['click', 'snapshot'])
  assert.deepEqual(m.cli.calls, [])
})

test('the irreversible-action stop still holds after resume', async () => {
  const prof = profile()
  const orca = fakeOrca()
  registerBuiltInControl(orca, { path: prof.path })
  const cli = fakeCli()
  const run = async (args) =>
    args[0] === 'snapshot'
      ? { browserPageId: 'p1', url: 'https://shop.example.com/', snapshot: '', refs: [{ ref: 'e3', role: 'button', name: '注文を確定する' }] }
      : cli.run(args)
  const m = mcp(prof, { cli: { ...cli, run } })
  await orca.invoke(PAUSE_COMMAND)
  await orca.invoke(RESUME_COMMAND)
  await m.call('snapshot')
  await assert.rejects(m.call('click', { element: 'e3' }), { code: 'browser_confirmation_required' })
  assert.equal(cli.calls.filter((c) => c[0] === 'click').length, 0)
})

// Worker ------------------------------------------------------------------------------------------
test('the worker registers the commands, shows the stop, and keeps it across a restart', async () => {
  const prof = profile()
  const deps = {
    builtInControlPath: prof.path,
    wireProductionSites: () => ({ sites: Object.assign(() => [], { unsafe: () => false }), start() {}, stop() {} }),
    writeLauncher: () => ({ path: 'spy', changed: false })
  }
  const first = fakeOrca()
  await worker.default(first, deps)
  try {
    assert.deepEqual(first.registered(), [PAUSE_COMMAND, RESUME_COMMAND])
    await first.invoke(PAUSE_COMMAND)
    assert.equal(first.bar.at(-1).text, 'ブラウザ: 内蔵AI停止中')
    assert.equal(first.bar.at(-1).tone, 'warning')
  } finally {
    await worker.deactivate()
  }
  // A new worker of the same profile starts stopped.
  const second = fakeOrca()
  await worker.default(second, deps)
  try {
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(second.bar.at(-1).text, 'ブラウザ: 内蔵AI停止中')
    await second.invoke(RESUME_COMMAND)
    assert.equal(second.bar.at(-1).text, 'ブラウザ')
  } finally {
    await worker.deactivate()
  }
})

test('the status bar keeps the handoff count while stopped', async () => {
  const orca = fakeOrca()
  let stopped = true
  const status = worker.handoffStatus(orca, () => false, () => stopped)
  await status.notify('p1', 'ログインしてください')
  assert.equal(orca.bar.at(-1).text, 'ブラウザ: 内蔵AI停止中・本人待ち 1')
  stopped = false
  await status.end('p1')
  assert.equal(orca.bar.at(-1).text, 'ブラウザ')
})
