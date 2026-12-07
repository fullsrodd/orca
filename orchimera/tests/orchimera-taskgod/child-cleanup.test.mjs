// The shared cleanup for test children (tests/fixtures/dot-cases/child-cleanup.mjs): only our own
// ChildProcess objects, only while they run, SIGTERM then SIGKILL, idempotent, and never a pid
// number. Every process here is a throwaway `node -e` started by this file.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createChildSet } from '../fixtures/dot-cases/child-cleanup.mjs'

// No pid-number signal may be sent by the code under test: record and refuse them.
const pidSignals = []
const realKill = process.kill
process.kill = (...args) => {
  pidSignals.push(args)
  throw new Error('process.kill must not be used')
}
const unrelated = []
test.after(async () => {
  process.kill = realKill
  // The unrelated children are stopped by their own ChildProcess objects, outside any set.
  await Promise.all(unrelated.map((child) => (child.exitCode !== null || child.signalCode !== null ? null : new Promise((resolve) => (child.once('exit', resolve), child.kill('SIGKILL'))))))
})

/** A node child that prints "ready" once its handlers are set; counts calls to its kill(). */
function node(code) {
  const child = spawn(process.execPath, ['-e', `${code}; process.stdout.write('ready\\n')`], { stdio: ['ignore', 'pipe', 'ignore'] })
  child.kills = []
  const kill = child.kill.bind(child)
  child.kill = (signal) => {
    child.kills.push(signal)
    return kill(signal)
  }
  child.ready = new Promise((resolve) => child.stdout.once('data', resolve))
  return child
}
const ended = (child) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve)))

test('(a) a child that has already ended gets no signal at all', async () => {
  const set = createChildSet({ graceMs: 200 })
  const child = set.add(node('process.exitCode = 0'))
  await ended(child)
  const result = await set.stop(child)
  assert.deepEqual(result.signals, [])
  assert.deepEqual(child.kills, [])
  assert.equal(result.ended, true)
  assert.deepEqual(pidSignals, [])
})

test('(b) a child that ignores SIGTERM is stopped with SIGKILL within the grace time', async () => {
  const set = createChildSet({ graceMs: 300 })
  const child = set.add(node("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"))
  await child.ready
  const started = Date.now()
  const result = await set.stop(child)
  const ms = Date.now() - started
  assert.deepEqual(result.signals, ['SIGTERM', 'SIGKILL'])
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL'])
  assert.equal(child.signalCode, 'SIGKILL')
  assert.ok(ms >= 300 && ms < 2000, `${ms} ms`)
  // A child that ends on SIGTERM gets no SIGKILL, and its timer does not hold the process.
  const polite = set.add(node('setInterval(() => {}, 1000)'))
  await polite.ready
  const quick = await set.stop(polite)
  assert.deepEqual(quick.signals, ['SIGTERM'])
  assert.deepEqual(pidSignals, [])
})

test('(c) stopping twice, or stopping all twice, sends nothing more', async () => {
  const set = createChildSet({ graceMs: 300 })
  const a = set.add(node('setInterval(() => {}, 1000)'))
  const b = set.add(node("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"))
  await Promise.all([a.ready, b.ready])
  const [first, second] = await Promise.all([set.stop(a), set.stop(a)])
  assert.deepEqual(first, second)
  await set.stopAll()
  await set.stopAll()
  assert.deepEqual(a.kills, ['SIGTERM'])
  assert.deepEqual(b.kills, ['SIGTERM', 'SIGKILL'])
  assert.ok(set.report().every((entry) => entry.ended))
  // A child the set never added is refused.
  assert.throws(() => set.stop({}), /not a child of this set/)
  assert.deepEqual(pidSignals, [])
})

test('(e) a process this cleanup did not start is left alone, still running', async () => {
  const set = createChildSet({ graceMs: 200 })
  const ours = set.add(node('setInterval(() => {}, 1000)'))
  const other = node('setInterval(() => {}, 1000)')
  unrelated.push(other)
  await Promise.all([ours.ready, other.ready])
  await set.stopAll()
  assert.equal(ours.signalCode, 'SIGTERM')
  // The unrelated one is still running and was never signalled.
  assert.deepEqual(other.kills, [])
  assert.equal(other.exitCode, null)
  assert.equal(other.signalCode, null)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(other.exitCode, null)
  assert.equal(other.signalCode, null)
  assert.deepEqual(pidSignals, [])
})

// CYCLE-030 revision 1: a child that never started has no pid; signalling it would be kill(0, …),
// our whole process group. Checked inside a detached child in its own process group, so a mistake
// could only reach that group.
test('a child that failed to start, stopped before its error, gets no signal and nothing reaches our group', async () => {
  const cleanupUrl = new URL('../fixtures/dot-cases/child-cleanup.mjs', import.meta.url).href
  const inner = `
    let gotSigterm = false
    process.on('SIGTERM', () => { gotSigterm = true })
    const { spawn } = await import('node:child_process')
    const { createChildSet } = await import(${JSON.stringify(cleanupUrl)})
    const set = createChildSet({ graceMs: 300, killWaitMs: 300 })
    const child = set.add(spawn('/nonexistent/not-a-program', [], { stdio: 'ignore' }))
    const kills = []
    const kill = child.kill.bind(child)
    child.kill = (signal) => { kills.push(signal); return kill(signal) }
    const pidAtStop = child.pid
    const result = await set.stop(child)
    await new Promise((resolve) => setTimeout(resolve, 200))
    process.stdout.write(JSON.stringify({ pidAtStop: pidAtStop ?? null, signals: result.signals, kills, ended: result.ended, gotSigterm }) + '\\n')
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', inner], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000)
  const code = await new Promise((resolve) => child.once('close', resolve))
  clearTimeout(timer)
  assert.equal(code, 0)
  const report = JSON.parse(out.trim())
  assert.deepEqual(report, { pidAtStop: null, signals: [], kills: [], ended: true, gotSigterm: false })
  assert.deepEqual(pidSignals, [])
})
