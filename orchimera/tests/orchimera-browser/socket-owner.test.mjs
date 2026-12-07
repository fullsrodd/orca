// Socket ownership against real Unix sockets. Every scenario runs in a child process whose cwd is a
// fixture folder and which uses short relative socket names, so the 104-byte sun_path limit never
// depends on where TEST_TMPDIR points. Nothing here touches the real home, a launcher or Chrome;
// main.mjs is exercised only through its activate() with the launcher writer replaced by a spy.
// Platforms: macOS arm64 verified by the writer; Linux has the same code path but was not run; Windows is refused.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'

const OWNER_URL = pathToFileURL(fileURLToPath(new URL('../../plugins/orchimera-browser/shared/socket-owner.mjs', import.meta.url))).href
const MAIN_URL = pathToFileURL(fileURLToPath(new URL('../../plugins/orchimera-browser/worker/main.mjs', import.meta.url))).href

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'sock-owner-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

const DRIVER = `
import { mkdirSync } from 'node:fs'
const owner = await import(process.env.OWNER_URL)
const [scenario, ...args] = process.argv.slice(2)
const noop = () => {}
const fail = (e) => ({ ok: false, code: e?.code, name: e?.name })
const say = (v) => process.stdout.write(JSON.stringify(v) + '\\n')
const waitStdinEnd = () => new Promise((r) => { process.stdin.resume(); process.stdin.on('end', r) })

if (scenario === 'hold') {
  const [path] = args
  if (path.includes('/')) mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  const held = await owner.acquireSocketOwner({ path, onConnection: noop })
  say({ ready: true })
  await waitStdinEnd()
  await held.release()
  say({ released: true })
} else if (scenario === 'try') {
  const [path, holdMs = '0'] = args
  try {
    const held = await owner.acquireSocketOwner({ path, onConnection: noop })
    await new Promise((r) => setTimeout(r, Number(holdMs)))
    await held.release()
    say({ ok: true })
  } catch (e) { say(fail(e)) }
} else if (scenario === 'successor') {
  const [path] = args
  const a = await owner.acquireSocketOwner({ path, onConnection: noop })
  // Predecessor dies without cleanup: listener gone, endpoint file left behind.
  await new Promise((r) => a.server.close(r))
  const b = await owner.acquireSocketOwner({ path, onConnection: noop })
  await a.release()
  const afterOldRelease = await owner.probeSocket(path)
  await b.release()
  const { existsSync } = await import('node:fs')
  say({ afterOldRelease, existsAfterOwnRelease: existsSync(path) })
} else if (scenario === 'pair') {
  const [first, second] = args
  try {
    await owner.acquireSocketOwners([{ path: first, onConnection: noop }, { path: second, onConnection: noop }])
    say({ ok: true })
  } catch (e) { say(fail(e)) }
} else if (scenario === 'main') {
  const [mode] = args
  const worker = await import(process.env.MAIN_URL)
  const sites = await import(process.env.SITES_URL)
  const { existsSync } = await import('node:fs')
  const calls = []
  const deps = {
    wireProductionSites: (options) => {
      const real = sites.wireProductionSites(options)
      return { ...real, start: () => { calls.push('sites.start'); real.start() }, stop: () => { calls.push('sites.stop'); real.stop() } }
    },
    writeLauncher: () => { calls.push('launcher'); return { path: 'spy', changed: false } }
  }
  const orca = { log: noop, host: { call: async () => ({}) } }
  const up = () => ({ browser: existsSync('run/browser.sock'), relay: existsSync('run/chrome-relay.sock') })
  // The host's order: await default(orca) -> ready -> later deactivate().
  if (mode === 'midstart') {
    const pending = worker.default(orca, deps)
    await worker.deactivate()
    await pending
    say({ ok: true, after: up(), calls })
  } else {
    try {
      const returned = await worker.default(orca, deps)
      const readyUp = up()
      await new Promise((r) => setTimeout(r, 100))
      await worker.deactivate()
      say({ ok: true, returned: typeof returned, deactivateExport: typeof worker.deactivate, readyUp, after: up(), calls })
    } catch (e) {
      await worker.deactivate()
      say({ ...fail(e), calls, browserLeft: existsSync('run/browser.sock') })
    }
  }
}
process.exit(0)
`

const driverPath = join(root, 'driver.mjs')
writeFileSync(driverPath, DRIVER)
let fixtureCount = 0
const fixture = () => {
  const dir = join(root, `fx${fixtureCount++}`)
  mkdirSync(dir)
  return dir
}

function run(cwd, ...args) {
  const child = spawn(process.execPath, [driverPath, ...args], {
    cwd,
    env: {
      ...process.env,
      OWNER_URL,
      MAIN_URL,
      SITES_URL: pathToFileURL(fileURLToPath(new URL('../../plugins/orchimera-browser/worker/chrome/production-sites.mjs', import.meta.url))).href,
      ORCHIMERA_RUN_DIR: 'run',
      ORCA_USER_DATA_PATH: cwd
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  const lines = () => out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
  const waitLine = async () => {
    for (let i = 0; i < 400; i++) {
      if (lines().length) return lines()[0]
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error(`no output from ${args.join(' ')}: ${err}`)
  }
  return { child, exited, lines, waitLine, err: () => err }
}

const result = async (cwd, ...args) => {
  const p = run(cwd, ...args)
  await p.exited
  return p.lines()[0] ?? { stderr: p.err() }
}
async function startHolder(cwd, path) {
  const holder = run(cwd, 'hold', path)
  assert.deepEqual(await holder.waitLine(), { ready: true })
  return holder
}
const stopHolder = async (holder) => {
  holder.child.stdin.end()
  await holder.exited
}

test('a live owner is refused as in-use and its endpoint is left alone', async () => {
  const cwd = fixture()
  const holder = await startHolder(cwd, 'a.sock')
  const before = lstatSync(join(cwd, 'a.sock'))
  assert.deepEqual(await result(cwd, 'try', 'a.sock'), { ok: false, code: 'in-use', name: 'SocketOwnerError' })
  const after = lstatSync(join(cwd, 'a.sock'))
  assert.equal(after.ino, before.ino)
  assert.equal((await result(cwd, 'try', 'a.sock')).code, 'in-use')
  await stopHolder(holder)
  assert.equal(existsSync(join(cwd, 'a.sock')), false, 'normal stop removes its own endpoint')
  assert.equal(existsSync(join(cwd, 'a.sock.lock')), false, 'no lock left behind')
})

test('parallel claimants: exactly one owns the endpoint at a time', async () => {
  const cwd = fixture()
  const claimants = Array.from({ length: 6 }, () => run(cwd, 'try', 'a.sock', '3000'))
  await Promise.all(claimants.map((c) => c.exited))
  const results = claimants.map((c) => c.lines()[0])
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results))
  for (const r of results.filter((x) => !x.ok)) assert.ok(['in-use', 'busy'].includes(r.code), JSON.stringify(r))
})

test('a stale socket left by a killed owner is replaced', async () => {
  const cwd = fixture()
  const holder = await startHolder(cwd, 'a.sock')
  holder.child.kill('SIGKILL')
  await holder.exited
  assert.equal(lstatSync(join(cwd, 'a.sock')).isSocket(), true, 'precondition: stale file remains')
  assert.deepEqual(await result(cwd, 'try', 'a.sock'), { ok: true })
})

test('a regular file or a symlink at the endpoint is refused and kept', async () => {
  const cwd = fixture()
  writeFileSync(join(cwd, 'a.sock'), 'precious')
  assert.equal((await result(cwd, 'try', 'a.sock')).code, 'not-socket')
  assert.equal(readFileSync(join(cwd, 'a.sock'), 'utf8'), 'precious')

  writeFileSync(join(cwd, 'target.txt'), 'target')
  symlinkSync('target.txt', join(cwd, 'b.sock'))
  assert.equal((await result(cwd, 'try', 'b.sock')).code, 'not-socket')
  assert.equal(lstatSync(join(cwd, 'b.sock')).isSymbolicLink(), true)
  assert.equal(readFileSync(join(cwd, 'target.txt'), 'utf8'), 'target')
})

test('a stale predecessor releasing late does not remove its successor', async () => {
  const cwd = fixture()
  const outcome = await result(cwd, 'successor', 'a.sock')
  assert.deepEqual(outcome, { afterOldRelease: 'live', existsAfterOwnRelease: false })
})

test('second endpoint failing releases the first and leaves the other worker intact', async () => {
  const cwd = fixture()
  const holder = await startHolder(cwd, 'b.sock')
  assert.equal((await result(cwd, 'pair', 'a.sock', 'b.sock')).code, 'in-use')
  assert.equal(existsSync(join(cwd, 'a.sock')), false, 'first endpoint released')
  assert.equal(existsSync(join(cwd, 'b.sock')), true, 'other worker keeps its endpoint')
  assert.equal((await result(cwd, 'try', 'b.sock')).code, 'in-use')
  await stopHolder(holder)

  // listen failure (missing folder) on the second endpoint also unwinds the first.
  const failed = await result(cwd, 'pair', 'c.sock', 'nodir/d.sock')
  assert.equal(failed.ok, false)
  assert.equal(existsSync(join(cwd, 'c.sock')), false)
})

test('worker activate (host order: await default, then deactivate): normal start writes the launcher after both sockets, stop releases them', async () => {
  const cwd = fixture()
  const outcome = await result(cwd, 'main', 'ok')
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  assert.deepEqual(outcome.readyUp, { browser: true, relay: true }, 'sockets exist by the time activate resolves')
  assert.equal(outcome.returned, 'undefined')
  assert.equal(outcome.deactivateExport, 'function')
  assert.deepEqual(outcome.after, { browser: false, relay: false })
  assert.deepEqual(outcome.calls, ['sites.start', 'launcher', 'sites.stop'])
})

test('worker deactivate during a start in progress leaves no sockets and no launcher', async () => {
  const cwd = fixture()
  const outcome = await result(cwd, 'main', 'midstart')
  assert.equal(outcome.ok, true, JSON.stringify(outcome))
  assert.deepEqual(outcome.after, { browser: false, relay: false })
  assert.equal(outcome.calls.includes('launcher'), false)
  assert.ok(outcome.calls.includes('sites.stop'))
})

test('worker activate: failed start stops the sites timer, skips the launcher, keeps the other owner', async () => {
  const cwd = fixture()
  const holder = await startHolder(cwd, 'run/chrome-relay.sock')
  const outcome = await result(cwd, 'main', 'fail')
  assert.equal(outcome.code, 'in-use', JSON.stringify(outcome))
  assert.deepEqual(outcome.calls.filter((c) => c !== 'sites.stop'), ['sites.start'])
  assert.ok(outcome.calls.includes('sites.stop'), 'production timer stopped')
  assert.equal(outcome.browserLeft, false, 'half-claimed endpoint released')
  assert.equal((await result(cwd, 'try', 'run/chrome-relay.sock')).code, 'in-use', 'other worker still serving')
  await stopHolder(holder)
})
