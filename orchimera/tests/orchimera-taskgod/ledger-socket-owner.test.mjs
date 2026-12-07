// The taskgod worker socket is owned exclusively (shared/socket-owner.mjs, copied from
// orchimera-browser): a second worker never displaces a live one, a dead socket is cleared and
// taken, a worker removes only its own socket, and only the owner runs the resident loops (so no
// notice goes out twice). Real Unix sockets in a temp ORCHIMERA_RUN_DIR (never ~/.orchimera/run);
// other workers run as child processes of this file, ended only through their ChildProcess objects.
// Platforms: macOS verified by the writer; Linux shares the code path but was not run; Windows is refused.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createChildSet } from '../fixtures/dot-cases/child-cleanup.mjs'
import { ledgerSocketPath, serveLedger } from '../../plugins/orchimera-taskgod/worker/ledger-socket.mjs'
import { registerDeadlineCommandsAlways, runWhileOwner } from '../../plugins/orchimera-taskgod/worker/main.mjs'
import { createDeadlineLoop, DEADLINE_STATUS_COMMAND, RINGING_KEY, TOGGLE_RINGING_COMMAND } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const SOCKET_URL = pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/ledger-socket.mjs')).href
// Short names: the socket and its private sibling (+ ".pid.hex") must fit the 104-byte sun_path.
const BASE = process.env.TEST_TMPDIR || tmpdir()
const dirs = []
const runDir = () => {
  const dir = mkdtempSync(join(BASE, 'o'))
  dirs.push(dir)
  return dir
}
const children = createChildSet({ graceMs: 3000 })
test.after(async () => {
  await children.stopAll()
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const fakeOrca = { log: () => {}, host: { call: async () => ({}) } }
const fakeClient = { request: async (method, path) => ({ method, path }) }
const envOf = (dir) => ({ ORCHIMERA_RUN_DIR: dir })

/** One request on the socket; resolves the reply (or rejects). */
function ask(dir, request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(ledgerSocketPath(envOf(dir)))
    let data = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      data += chunk
      if (data.includes('\n')) {
        socket.destroy()
        resolve(JSON.parse(data.slice(0, data.indexOf('\n'))))
      }
    })
    socket.on('error', reject)
  })
}

// A worker in its own process: claims, says { ok } or { code }, holds until its stdin ends.
const WORKER = `
const { serveLedger } = await import(${JSON.stringify(SOCKET_URL)})
const say = (v) => process.stdout.write(JSON.stringify(v) + '\\n')
let stop
try {
  stop = await serveLedger({ log() {} }, { request: async () => ({ from: process.pid }) }, {})
  say({ ok: true })
} catch (e) {
  say({ ok: false, code: e.code, message: e.message })
}
process.stdin.resume()
process.stdin.on('end', async () => { await stop?.(); say({ released: true }); process.exit(0) })
`
function worker(dir) {
  const child = children.add(spawn(process.execPath, ['--input-type=module', '-e', WORKER], { env: { PATH: '/usr/bin:/bin', HOME: dir, ORCHIMERA_RUN_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] }))
  const lines = []
  let buffer = ''
  const waiters = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
      waiters.splice(0).forEach((wake) => wake())
    }
  })
  const line = async (n) => {
    while (lines.length <= n) await new Promise((resolve) => waiters.push(resolve))
    return lines[n]
  }
  return { child, first: () => line(0), end: async () => { child.stdin.end(); return line(1) } }
}

test('a live worker keeps its socket: a second one fails with already_owned and the first keeps answering', async () => {
  const dir = runDir()
  const a = worker(dir)
  assert.deepEqual(await a.first(), { ok: true })
  await assert.rejects(serveLedger(fakeOrca, fakeClient, { env: envOf(dir) }), (error) => error.code === 'already_owned' && /not taking it over/.test(error.message))
  const b = worker(dir)
  assert.equal((await b.first()).code, 'already_owned')
  // The first still serves every op.
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
  assert.equal((await ask(dir, { op: 'ledger', method: 'GET', path: '/guide' })).ok, true)
  assert.match((await ask(dir, { op: 'cases_submit', messages: [] })).error, /保存先がありません/)
  assert.deepEqual(await b.end(), { released: true })
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true }, 'the refused one removed nothing on its way out')
  assert.deepEqual(await a.end(), { released: true })
  assert.equal(existsSync(ledgerSocketPath(envOf(dir))), false, 'the owner removes its own socket')
})

test('a dead socket left behind is cleared and taken', async () => {
  const dir = runDir()
  const a = worker(dir)
  assert.deepEqual(await a.first(), { ok: true })
  // Ends without cleanup (SIGTERM, no handler): the socket file stays, nothing listens.
  await children.stop(a.child)
  assert.ok(lstatSync(ledgerSocketPath(envOf(dir))).isSocket())
  const stop = await serveLedger(fakeOrca, fakeClient, { env: envOf(dir) })
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
  await stop()
  assert.equal(existsSync(ledgerSocketPath(envOf(dir))), false)
})

test('stopping removes only its own socket, never a successor’s', async () => {
  const dir = runDir()
  const stopOld = await serveLedger(fakeOrca, fakeClient, { env: envOf(dir) })
  // Someone removed the old endpoint and a new worker took the name.
  rmSync(ledgerSocketPath(envOf(dir)))
  const b = worker(dir)
  assert.deepEqual(await b.first(), { ok: true })
  await stopOld()
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true }, 'the successor still answers')
  assert.deepEqual(await b.end(), { released: true })
})

test('several workers starting at once: exactly one owns the socket', async () => {
  const dir = runDir()
  const all = Array.from({ length: 4 }, () => worker(dir))
  const results = await Promise.all(all.map((w) => w.first()))
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results))
  for (const r of results.filter((r) => !r.ok)) assert.ok(['already_owned', 'busy'].includes(r.code), JSON.stringify(r))
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
  await Promise.all(all.map((w) => w.end()))
})

test('Windows (injected platform) is refused with a reason, creating nothing', async () => {
  const dir = runDir()
  await assert.rejects(serveLedger(fakeOrca, fakeClient, { env: envOf(dir), platform: 'win32' }), (error) => error.code === 'unsupported' && /Windows/.test(error.message))
  assert.equal(existsSync(ledgerSocketPath(envOf(dir))), false)
})

// Only the owner runs the loops ------------------------------------------------------------------
const HOUR = 3_600_000
const NOW = new Date(2026, 10, 9, 13).getTime()
function fakeTimers() {
  const pending = []
  return {
    pending,
    setTimeoutFn: (fn, ms) => {
      const handle = { fn, ms }
      pending.push(handle)
      return handle
    },
    clearTimeoutFn: (handle) => {
      const index = pending.indexOf(handle)
      if (index >= 0) pending.splice(index, 1)
    },
    fire: async () => {
      const due = pending.splice(0)
      for (const handle of due) handle.fn()
    }
  }
}
/**
 * A worker as main.mjs's activate builds it: the commands registered first (a fake host registry),
 * then the real serveLedger and a real deadline loop with fake I/O, run only while owning.
 */
function residentWorker(dir, sent, timers, { failStarts = 0 } = {}) {
  const logs = []
  let starts = 0
  const loops = []
  const storage = new Map([[RINGING_KEY, true]])
  const registry = new Map()
  let running = null
  let owner = null
  registerDeadlineCommandsAlways({ register: (name, fn) => registry.set(name, fn) }, { loop: () => running, standby: () => owner?.standby() ?? null })
  owner = runWhileOwner({
    claim: () => serveLedger(fakeOrca, fakeClient, { env: envOf(dir) }),
    log: (m) => logs.push(m),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    start: () => {
      starts += 1
      if (failStarts > 0) {
        failStarts -= 1
        throw new Error('made-up start failure')
      }
      const loop = createDeadlineLoop({
        client: {
          load: async () => ({ api: 'x' }),
          readTasks: async (now) => ({ result: { kind: 'ok', tasks: [{ id: 't1', title: '架空の締切', status: 'doing', due: new Date(NOW + 20 * HOUR).toISOString() }], at: now }, fresh: true })
        },
        storage: { get: async (key) => structuredClone(storage.get(key) ?? null), set: async (key, value) => void storage.set(key, structuredClone(value)) },
        notify: async (m) => void sent.push(m),
        now: () => NOW,
        setIntervalFn: () => null,
        clearIntervalFn: () => {}
      })
      loops.push(loop)
      loop.start()
      running = loop
      return () => {
        running = null
        loop.stop()
      }
    }
  })
  return { owner, logs, starts: () => starts, loops, registry, storage }
}

test('two workers: only the owner runs the deadline loop, so the deadline notice goes out once', async () => {
  const dir = runDir()
  const sent = []
  const timers = fakeTimers()
  const first = residentWorker(dir, sent, timers)
  await first.owner.ready
  const second = residentWorker(dir, sent, timers)
  await second.owner.ready
  assert.equal(first.starts(), 1)
  assert.equal(second.starts(), 0)
  assert.equal(second.logs.length, 1)
  assert.match(second.logs[0], /standing by \(already_owned\).*not started here/)
  // Let both tick (the owner's loop ticked on start; tick it again) and the standby retry once.
  await first.loops[0].tick()
  await timers.fire()
  await second.owner.ready
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(second.starts(), 0)
  assert.equal(second.logs.length, 1, 'the same refusal is logged once, not every minute')
  assert.equal(sent.length, 1, JSON.stringify(sent.map((m) => m.title)))
  // The owner ends: the standby takes over on its next try and only then starts its loops.
  await first.owner.stop()
  assert.equal(existsSync(ledgerSocketPath(envOf(dir))), false)
  await timers.fire()
  for (let i = 0; i < 100 && second.starts() === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(second.starts(), 1)
  assert.match(second.logs.at(-1), /now owns the ledger socket/)
  assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
  await second.owner.stop()
  assert.equal(timers.pending.length, 0)
})

test('Windows: the worker stands by for good (no retry, no loops)', async () => {
  const timers = fakeTimers()
  const logs = []
  let starts = 0
  const owner = runWhileOwner({
    claim: () => serveLedger(fakeOrca, fakeClient, { env: envOf(runDir()), platform: 'win32' }),
    log: (m) => logs.push(m),
    start: () => (starts += 1, () => {}),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  })
  await owner.ready
  assert.equal(starts, 0)
  assert.equal(timers.pending.length, 0)
  assert.match(logs[0], /standing by \(unsupported\)/)
  await owner.stop()
})

test('the deadline commands are registered whether owning or standing by, and answer either way', async () => {
  const dir = runDir()
  const sent = []
  const timers = fakeTimers()
  const first = residentWorker(dir, sent, timers)
  await first.owner.ready
  const second = residentWorker(dir, sent, timers)
  await second.owner.ready
  for (const w of [first, second]) assert.deepEqual([...w.registry.keys()].sort(), [DEADLINE_STATUS_COMMAND, TOGGLE_RINGING_COMMAND].sort())
  // Standing by: status says so with the reason; the toggle changes nothing and rings nothing.
  const status = JSON.parse(await second.registry.get(DEADLINE_STATUS_COMMAND)())
  assert.deepEqual([status.role, status.reason], ['standby', 'already_owned'])
  assert.match(status.message, /待機中です。別の Orca が/)
  const toggled = await second.registry.get(TOGGLE_RINGING_COMMAND)()
  assert.match(toggled, /待機中.*担当している Orca で行ってください（ここでは何も変えていません）/)
  assert.equal(second.storage.get(RINGING_KEY), true)
  // The owner answers as before.
  assert.equal(JSON.parse(await first.registry.get(DEADLINE_STATUS_COMMAND)()).ringing, '鳴らす')
  await first.loops[0].tick()
  assert.equal(sent.length, 1)
  // After the takeover the same handlers answer as the owner.
  await first.owner.stop()
  await timers.fire()
  for (let i = 0; i < 100 && second.starts() === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(second.starts(), 1)
  assert.equal(JSON.parse(await second.registry.get(DEADLINE_STATUS_COMMAND)()).ringing, '鳴らす')
  assert.match(await second.registry.get(TOGGLE_RINGING_COMMAND)(), /「鳴らさない」に切り替えました/)
  assert.equal(second.storage.get(RINGING_KEY), false)
  await second.owner.stop()
})

test('Windows standby: status explains it cannot take the work here', async () => {
  const registry = new Map()
  let owner = null
  registerDeadlineCommandsAlways({ register: (name, fn) => registry.set(name, fn) }, { loop: () => null, standby: () => owner?.standby() ?? null })
  owner = runWhileOwner({
    claim: () => serveLedger(fakeOrca, fakeClient, { env: envOf(runDir()), platform: 'win32' }),
    log: () => {},
    start: () => () => {},
    setTimeoutFn: () => null,
    clearTimeoutFn: () => {}
  })
  await owner.ready
  const status = JSON.parse(await registry.get(DEADLINE_STATUS_COMMAND)())
  assert.equal(status.reason, 'unsupported')
  assert.match(status.message, /Windows のため/)
  await owner.stop()
})

test('a start that throws after taking the socket: logged, socket given back, standing by, then retried', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const dir = runDir()
    const sent = []
    const timers = fakeTimers()
    const w = residentWorker(dir, sent, timers, { failStarts: 1 })
    await w.owner.ready
    assert.equal(w.starts(), 1)
    assert.match(w.logs.at(-1), /could not start its loops \(made-up start failure\); socket given back/)
    assert.equal(existsSync(ledgerSocketPath(envOf(dir))), false, 'the socket was given back')
    assert.equal(w.owner.standby().code, 'start-failed')
    assert.equal(JSON.parse(await w.registry.get(DEADLINE_STATUS_COMMAND)()).role, 'standby')
    assert.equal(timers.pending.length, 1)
    await timers.fire()
    for (let i = 0; i < 100 && w.starts() < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    for (let i = 0; i < 100 && w.owner.standby() !== null; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(w.starts(), 2)
    assert.equal(w.owner.standby(), null)
    assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
    await w.owner.stop()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

// An async start (CYCLE-036): failures and stop() races --------------------------------------------
async function withUnhandledWatch(body) {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    await body()
    await new Promise((resolve) => setTimeout(resolve, 30))
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
  assert.deepEqual(unhandled, [])
}
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
}
/** A deferred the test settles by hand. */
function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)))
  return { promise, resolve, reject }
}
function asyncOwner(dir, starts) {
  const timers = fakeTimers()
  const logs = []
  let calls = 0
  const owner = runWhileOwner({
    claim: () => serveLedger(fakeOrca, fakeClient, { env: envOf(dir) }),
    log: (m) => logs.push(m),
    start: () => starts[calls++](),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  })
  return { owner, timers, logs, calls: () => calls }
}
const sockExists = (dir) => existsSync(ledgerSocketPath(envOf(dir)))

test('async start that rejects: no unhandled rejection, socket given back, start-failed, then the retry owns it', async () => {
  await withUnhandledWatch(async () => {
    const dir = runDir()
    let stopped = 0
    const w = asyncOwner(dir, [async () => { throw new Error('made-up async failure') }, async () => () => void (stopped += 1)])
    await w.owner.ready
    assert.equal(w.owner.standby().code, 'start-failed')
    assert.match(w.logs.at(-1), /could not start its loops \(made-up async failure\); socket given back, trying again in 60s/)
    assert.equal(sockExists(dir), false)
    assert.equal(w.timers.pending.length, 1)
    await w.timers.fire()
    await until(() => w.owner.standby() === null)
    assert.equal(w.owner.standby(), null)
    assert.deepEqual(await ask(dir, { op: 'ping' }), { ok: true })
    await w.owner.stop()
    assert.equal(stopped, 1)
    assert.equal(sockExists(dir), false)
    assert.equal(w.timers.pending.length, 0)
  })
})

test('stop() while an async start is still running, which then succeeds: its services are stopped and the socket freed', async () => {
  await withUnhandledWatch(async () => {
    const dir = runDir()
    const gate = deferred()
    let stopped = 0
    const w = asyncOwner(dir, [() => gate.promise])
    await until(() => w.calls() === 1)
    const stopping = w.owner.stop()
    gate.resolve(async () => void (stopped += 1))
    await stopping
    assert.equal(stopped, 1)
    assert.equal(sockExists(dir), false)
    assert.equal(w.timers.pending.length, 0)
  })
})

test('stop() while an async start is still running, which then rejects: no retry, no socket, nothing unhandled', async () => {
  await withUnhandledWatch(async () => {
    const dir = runDir()
    const gate = deferred()
    const w = asyncOwner(dir, [() => gate.promise])
    await until(() => w.calls() === 1)
    const stopping = w.owner.stop()
    gate.reject(new Error('made-up late failure'))
    await stopping
    assert.equal(sockExists(dir), false)
    assert.equal(w.timers.pending.length, 0)
    assert.equal(w.calls(), 1)
  })
})

test('stop() while standing by after an async start failure: the retry timer is cleared, nothing left', async () => {
  await withUnhandledWatch(async () => {
    const dir = runDir()
    const w = asyncOwner(dir, [() => Promise.reject(new Error('made-up failure'))])
    await w.owner.ready
    assert.equal(w.timers.pending.length, 1)
    await w.owner.stop()
    assert.equal(w.timers.pending.length, 0)
    assert.equal(sockExists(dir), false)
    assert.equal(w.calls(), 1)
  })
})

test('a sync start behaves as before (owns, stops its services once, frees the socket)', async () => {
  await withUnhandledWatch(async () => {
    const dir = runDir()
    let stopped = 0
    const w = asyncOwner(dir, [() => () => void (stopped += 1)])
    await w.owner.ready
    assert.equal(w.owner.standby(), null)
    assert.ok(sockExists(dir))
    await w.owner.stop()
    await w.owner.stop()
    assert.equal(stopped, 1)
    assert.equal(sockExists(dir), false)
  })
})
