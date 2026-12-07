// The (a) route's plugin side end to end with made-up data: chathub stub (stdio MCP) → "Bot role"
// script → the real taskgod MCP server (stdio) → the real worker socket in a temp run dir → the
// case ledger. Every child runs with a minimal environment (env -i style: PATH, a temp HOME, the
// temp run dir), so none can pick up a real chathub, sign-in or socket. This proves the plugin
// side only; it says nothing about a real Bot or Automation.
// Cleanup touches only the ChildProcess objects this file spawned (child-cleanup.mjs), never a pid
// number; process.kill is watched and must never be called.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createChildSet } from '../fixtures/dot-cases/child-cleanup.mjs'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const STUB = join(REPO, 'tests/fixtures/dot-cases/chathub-stub.mjs')
const BOT = join(REPO, 'tests/fixtures/dot-cases/bot-emulator.mjs')
const TASKGOD = join(REPO, 'plugins/orchimera-taskgod/mcp/server.mjs')
const CASE_URL = pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/case-ledger.mjs')).href
const SOCKET_URL = pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/ledger-socket.mjs')).href

// Short names: the worker socket and its private sibling (+ ".pid.hex") must fit the 104-byte sun_path.
const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'e'))
const children = createChildSet({ graceMs: 3000 })
const realRun = join(homedir(), '.orchimera', 'run')
const realRunBefore = existsSync(realRun) ? readdirSync(realRun).sort() : null
// Any pid-number signal from this file would be a bug: record and refuse them.
const pidSignals = []
const realKill = process.kill
process.kill = (...args) => {
  pidSignals.push(args)
  throw new Error('process.kill must not be used here')
}

test.after(async () => {
  // Only our own children, and only those still running.
  await children.stopAll()
  process.kill = realKill
  rmSync(root, { recursive: true, force: true })
})

let counter = 0
/** A fresh world: temp HOME, run dir and ledger file, and the minimal environment for children. */
function world() {
  const dir = join(root, `w${counter++}`)
  const home = join(dir, 'h')
  const run = join(dir, 'r')
  mkdirSync(home, { recursive: true })
  mkdirSync(run, { recursive: true })
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: dir, ORCHIMERA_RUN_DIR: run, LEDGER_FILE: join(dir, 'ledger.json') }
  return { dir, home, run, env, ledgerFile: env.LEDGER_FILE }
}

const WORKER = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const { createCaseLedgerStore } = await import(${JSON.stringify(CASE_URL)})
const { serveLedger } = await import(${JSON.stringify(SOCKET_URL)})
const file = process.env.LEDGER_FILE
const all = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
const storage = {
  get: async (key) => all()[key] ?? null,
  set: async (key, value) => writeFileSync(file, JSON.stringify({ ...all(), [key]: value }))
}
await serveLedger({ log() {} }, { request: async () => { throw new Error('no TaskGod here') } }, { cases: createCaseLedgerStore(storage) })
`

/** The worker as its own process in the world's minimal environment; resolves when listening. */
async function startWorker(w) {
  const child = children.add(spawn(process.execPath, ['--input-type=module', '-e', WORKER], { env: w.env, stdio: 'ignore' }))
  const socket = join(w.run, 'taskgod.sock')
  const started = Date.now()
  while (!existsSync(socket)) {
    if (Date.now() - started > 5000) throw new Error('worker did not start')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return child
}

/** Stops one of our own children (SIGTERM, then SIGKILL) and waits for it. */
const stopChild = (child) => children.stop(child)

/**
 * Runs the Bot role once; { code, line, err, children, ms }. children: the Bot role's own report
 * of its children (each ended, with the signals it sent), from their ChildProcess objects.
 */
function bot(w, { scenario = 'normal', set, taskgod = [process.execPath, TASKGOD], timeout = 8000, grace = 3000 } = {}) {
  const stub = [process.execPath, STUB, ...(set ? ['--set', set] : [])]
  const started = Date.now()
  const child = children.add(
    spawn(
      process.execPath,
      [BOT, '--stub', JSON.stringify(stub), '--taskgod', JSON.stringify(taskgod), '--scenario', scenario, '--timeout', String(timeout), '--grace', String(grace)],
      { env: w.env, stdio: ['ignore', 'pipe', 'pipe'] }
    )
  )
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (err += chunk))
  return new Promise((resolve) =>
    child.on('close', (code) => {
      const line = JSON.parse(out.trim().split('\n').at(-1) || '{}')
      resolve({ code, line, err, children: line.children ?? [], ms: Date.now() - started, process: child })
    })
  )
}

/** Every child the Bot role started has ended (seen by the Bot role on its ChildProcess). */
const allEnded = (run) => run.children.length > 0 && run.children.every((entry) => entry.ended)

const ledger = (w) => (existsSync(w.ledgerFile) ? JSON.parse(readFileSync(w.ledgerFile, 'utf8')).messageCases?.cases ?? [] : [])

test('first run takes the made-up mail and chat; a resend adds nothing; Mention digest rooms are not taken', async () => {
  const w = world()
  const worker = await startWorker(w)
  try {
    const first = await bot(w)
    assert.equal(first.code, 0, first.err)
    assert.deepEqual(
      [first.line.result.accepted, first.line.result.added, first.line.result.notTaken, first.line.result.rejected, first.line.result.cases],
      [4, 3, 1, 0, 2]
    )
    assert.deepEqual(first.line.result.notTakenReasons, [{ index: 3, reason: 'Mention digest の部屋は案件にしません' }])
    const cases = ledger(w)
    assert.deepEqual(cases.map((c) => [c.id, c.messages.map((m) => [m.id, m.fromMe])]).sort(), [
      ['chat:!room-b:example.invalid', [['chat-b1-1', false]]],
      ['mail:thread-a1', [['mail-a1-1', false], ['mail-a1-2', true]]]
    ])
    // The original text, id and time are what the ledger keeps.
    assert.equal(cases.find((c) => c.id === 'mail:thread-a1').messages[0].text, '見積をご確認ください（架空の本文）')
    assert.equal(cases.find((c) => c.id === 'mail:thread-a1').messages[0].at, Date.parse('2026-11-09T01:00:00Z'))
    const again = await bot(w)
    assert.equal(again.code, 0, again.err)
    assert.deepEqual([again.line.result.added, again.line.result.notTaken, again.line.result.cases], [0, 4, 2])
    assert.deepEqual(ledger(w).map((c) => c.messages.length).sort(), [1, 2])
  } finally {
    await stopChild(worker)
  }
})

test('some invalid: the valid ones are taken, the invalid ones are refused with reasons', async () => {
  const w = world()
  const worker = await startWorker(w)
  try {
    const run = await bot(w, { scenario: 'corrupt' })
    assert.equal(run.code, 0, run.err)
    assert.deepEqual([run.line.result.accepted, run.line.result.added, run.line.result.rejected], [4, 3, 2])
    const reasons = run.line.result.reasons
    assert.deepEqual(reasons.map((r) => r.index), [4, 5])
    assert.match(reasons[0].reasons.join(' '), /fromMe/)
    assert.match(reasons[1].reasons.join(' '), /text が長すぎます（2000文字まで）/)
    assert.ok(!ledger(w).some((c) => c.messages.some((m) => ['no-fromme', 'too-long'].includes(m.id))))
  } finally {
    await stopChild(worker)
  }
})

test('missing fromMe everywhere: nothing is taken, every message is refused', async () => {
  const w = world()
  const worker = await startWorker(w)
  try {
    const run = await bot(w, { scenario: 'missing-fromMe' })
    assert.equal(run.code, 0, run.err)
    assert.deepEqual([run.line.result.accepted, run.line.result.added, run.line.result.rejected], [0, 0, 4])
    assert.ok(run.line.result.reasons.every((r) => r.reasons.some((reason) => reason.includes('fromMe'))))
    assert.deepEqual(ledger(w), [])
  } finally {
    await stopChild(worker)
  }
})

test('a Bot’s own state and review claims are ignored: cases stay unclassified and unreviewed', async () => {
  const w = world()
  const worker = await startWorker(w)
  try {
    const run = await bot(w, { scenario: 'claim-state' })
    assert.equal(run.code, 0, run.err)
    for (const entry of ledger(w)) {
      assert.equal(entry.state, 'unclassified')
      assert.equal(entry.importance, 0)
      assert.equal('reviewEvidence' in entry || 'due' in entry || 'classifiedFor' in entry, false)
    }
  } finally {
    await stopChild(worker)
  }
})

// CYCLE-038: "production default" now means the worker without a resolved chathub definition (it
// passes no identity evidence then); with one, see main-chathub-wiring.test.mjs.
test('received-request, no chathub definition: a Bot saying "addressed to the owner" gives no notice after a tick', async () => {
  const { createDeadlineLoop } = await import(pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/deadline-loop.mjs')).href)
  const { receivedRequestReasons } = await import(pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/case-notices.mjs')).href)
  const { FAKE_assumeVerifiedIdentity_TEST_ONLY } = await import(pathToFileURL(join(REPO, 'tests/fixtures/dot-cases/fake-verified-identity.mjs')).href)
  const w = world()
  // Identity-looking settings in the env (the worker's and this process's) select nothing.
  const env = { ...w.env, ORCHIMERA_IDENTITY_VERIFIER: 'fake', ORCHIMERA_ASSUME_VERIFIED: '1' }
  const worker = await startWorker({ ...w, env })
  const before = Date.now()
  try {
    const run = await bot({ ...w, env }, { scenario: 'addressed' })
    assert.equal(run.code, 0, run.err)
    assert.equal(run.line.ok, true)
    assert.deepEqual(run.line.result.addressedToUserClaims, { count: run.line.result.accepted - ledger(w).flatMap((c) => c.messages).filter((m) => m.fromMe).length, status: 'unverified' })
  } finally {
    await stopChild(worker)
  }
  const cases = ledger(w)
  const inbound = cases.flatMap((entry) => entry.messages.filter((m) => !m.fromMe).map((m) => [entry, m]))
  assert.ok(inbound.length > 0)
  for (const [entry, m] of inbound) {
    // Stored only as an unverified claim; the Bot's identity fields and submittedAt are dropped.
    assert.equal(m.addressedToUserClaim, true)
    assert.equal('identityVerified' in m || 'recipientId' in m || 'addressedToUser' in m, false)
    assert.ok(m.submittedAt >= before && m.submittedAt <= Date.now(), 'the worker’s own receipt time')
    assert.ok(receivedRequestReasons(entry, m, { now: m.submittedAt + 60_000 }).includes('authenticated_identity_unverified'))
  }
  // The stub's messages carry fixed made-up times; for the identity boundary only, move every
  // message to just before the submission (and the clock to one minute after it), so that freshness,
  // the 24 h rule and quiet hours (hour fixed at 13) cannot be what blocks the notice.
  const now = Math.max(...inbound.map(([, m]) => m.submittedAt)) + 60_000
  const stored = JSON.parse(readFileSync(w.ledgerFile, 'utf8'))
  for (const entry of stored.messageCases.cases) for (const m of entry.messages) m.at = m.submittedAt - (m.fromMe ? 120_000 : 60_000)
  const reasonsNow = stored.messageCases.cases.flatMap((entry) => entry.messages.filter((m) => !m.fromMe).map((m) => receivedRequestReasons(entry, m, { now })))
  // (a) Default verifier: the only reason left is the identity (the addressee follows from it).
  const blocked = reasonsNow.filter((r) => r.length > 0)
  assert.ok(blocked.length > 0)
  for (const r of blocked) assert.deepEqual(r.filter((x) => x !== 'personal_addressee_unverified'), ['authenticated_identity_unverified'])
  const tick = async (verifier) => {
    const file = join(w.dir, `tick-${verifier ? 'fake' : 'default'}.json`)
    writeFileSync(file, JSON.stringify(stored))
    const all = () => JSON.parse(readFileSync(file, 'utf8'))
    const storage = { get: async (key) => all()[key] ?? null, set: async (key, value) => writeFileSync(file, JSON.stringify({ ...all(), [key]: value })) }
    const sent = []
    const loop = createDeadlineLoop({
      client: { load: async () => null },
      calendar: { read: async () => ({ source: 'unconfigured', events: [] }) },
      storage,
      notify: async (m) => void sent.push(m),
      now: () => now,
      hour: () => 13,
      ...(verifier ? { testOnlyIdentityVerifier: verifier } : {})
    })
    await loop.tick()
    return sent
  }
  process.env.ORCHIMERA_IDENTITY_VERIFIER = 'fake'
  try {
    // (a) As the worker builds it without a chathub definition (no verifier passed): nothing.
    assert.deepEqual(await tick(), [])
    // (b) Same input, same hour, only the TEST-ONLY fake verifier swapped in: a notice goes out.
    const ids = stored.messageCases.cases.flatMap((entry) => entry.messages.filter((m) => !m.fromMe).map((m) => m.id))
    const sent = await tick(FAKE_assumeVerifiedIdentity_TEST_ONLY({ addressedMessageIds: ids.slice(0, 1) }))
    assert.equal(sent.length, 1)
    assert.match(sent[0].text, /本人宛メッセージを取得しました/)
  } finally {
    delete process.env.ORCHIMERA_IDENTITY_VERIFIER
  }
})

test('received-request with the read-only chathub evidence (made-up stub, test-only injection): one notice to the owner, none to others; the default still none', async () => {
  const { createDeadlineLoop } = await import(pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/deadline-loop.mjs')).href)
  const { createChathubIdentityVerifier, createChathubReader } = await import(pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/chathub-evidence.mjs')).href)
  const { resolveChathubLaunch } = await import(pathToFileURL(join(REPO, 'plugins/orchimera-taskgod/worker/chathub-launch.mjs')).href)
  const EVIDENCE_STUB = join(REPO, 'tests/fixtures/dot-cases/chathub-evidence-stub.mjs')
  const w = world()
  const worker = await startWorker(w)
  const ME = '@me:example.org'
  const sentAt = Date.now() - 10 * 60_000
  const messages = [
    { source: 'chat', key: '!to-me:example.org', account: 'acc1', messageId: '$m1', at: sentAt, fromMe: false, text: '確認をお願いします（架空）', title: '本人宛の部屋', sender: '@taro:example.org' },
    { source: 'chat', key: '!others:example.org', account: 'acc1', messageId: '$m2', at: sentAt, fromMe: false, text: '共有です（架空）', title: '他人宛の部屋', sender: '@taro:example.org' }
  ]
  // Submitted through the real taskgod MCP server to the real worker socket.
  const server = children.add(spawn(process.execPath, [TASKGOD], { env: w.env, stdio: ['pipe', 'pipe', 'ignore'] }))
  const replies = []
  let buffer = ''
  server.stdout.setEncoding('utf8')
  server.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      replies.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
    }
  })
  const rpc = async (id, method, params) => {
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    for (let i = 0; i < 500 && !replies.some((r) => r.id === id); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    return replies.find((r) => r.id === id)
  }
  try {
    await rpc(1, 'initialize', {})
    const reply = await rpc(2, 'tools/call', { name: 'dot_cases_submit', arguments: { messages } })
    assert.equal(JSON.parse(reply.result.content[0].text).accepted, 2)
  } finally {
    await stopChild(server)
    await stopChild(worker)
  }
  const cases = ledger(w)
  const now = Math.max(...cases.flatMap((c) => c.messages.map((m) => m.submittedAt))) + 60_000
  // The made-up chathub: the first room mentions the owner, the second mentions someone else.
  const wire = (roomId, id, body, mentioned) => ({
    version: 1, source: 'chat', checkedAt: now - 60_000, roomId, direct: false, historyComplete: true, fullText: true, upstreamLatestVerified: false, reasons: ['upstream_sync_unverified'],
    owner: { accountId: 'acc1', userId: ME, primaryUserId: ME, verified: true },
    participants: { joined: ['@taro:example.org', ME, '@hanako:example.org'], verified: true },
    events: [{ event_id: id, sender: '@taro:example.org', origin_server_ts: sentAt, type: 'm.room.message', content: { body, msgtype: 'm.text', 'm.mentions': { user_ids: [mentioned] } } }]
  })
  const fixture = join(w.dir, 'evidence.json')
  writeFileSync(fixture, JSON.stringify({ answers: {
    'chathub_messages:!to-me:example.org': wire('!to-me:example.org', '$m1', messages[0].text, ME),
    'chathub_messages:!others:example.org': wire('!others:example.org', '$m2', messages[1].text, '@hanako:example.org')
  } }))
  const configPath = join(w.dir, 'claude.json')
  writeFileSync(configPath, JSON.stringify({ mcpServers: { chathub: { command: process.execPath, args: [EVIDENCE_STUB, '--fixture', fixture, '--calls', join(w.dir, 'calls.jsonl')], env: {} } } }))
  const evidence = createChathubIdentityVerifier({
    resolveLaunch: () => resolveChathubLaunch({ configPath }),
    createReader: (launch) => createChathubReader({ launch, callTimeoutMs: 5_000, graceMs: 1_000 }),
    now: () => now
  })
  assert.deepEqual(await evidence.prepare(cases), { checked: 2, verified: 2, calls: 2 })
  const tick = async (verifier) => {
    const file = join(w.dir, `tick-${verifier ? 'evidence' : 'default'}.json`)
    writeFileSync(file, readFileSync(w.ledgerFile, 'utf8'))
    const all = () => JSON.parse(readFileSync(file, 'utf8'))
    const storage = { get: async (key) => all()[key] ?? null, set: async (key, value) => writeFileSync(file, JSON.stringify({ ...all(), [key]: value })) }
    const sent = []
    const loop = createDeadlineLoop({
      client: { load: async () => null },
      calendar: { read: async () => ({ source: 'unconfigured', events: [] }) },
      storage,
      notify: async (m) => void sent.push(m),
      now: () => now,
      hour: () => 13,
      ...(verifier ? { testOnlyIdentityVerifier: verifier } : {})
    })
    await loop.tick()
    return sent
  }
  // Test-only injection of the evidence verifier: the owner's message only.
  const sent = await tick(evidence.verifier)
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /^本人宛の部屋で@taro:example.orgから本人宛メッセージを取得しました。/)
  // The worker without a chathub definition (no verifier passed): still none.
  assert.deepEqual(await tick(), [])
})

test('concurrent Bot runs lose nothing', async () => {
  const w = world()
  const worker = await startWorker(w)
  try {
    const [a, b] = await Promise.all([bot(w, { set: 'a' }), bot(w, { set: 'b' })])
    assert.equal(a.code, 0, a.err)
    assert.equal(b.code, 0, b.err)
    assert.deepEqual(ledger(w).map((c) => c.id).sort(), ['chat:!room-b:example.invalid', 'mail:thread-a1'])
  } finally {
    await stopChild(worker)
  }
})

test('a stopped worker or a crashing MCP server is a failure with a reason, never a success; every child ends either way', async () => {
  const w = world()
  const stopped = await bot(w)
  assert.equal(stopped.code, 1)
  assert.equal(stopped.line.ok, false)
  assert.match(stopped.line.reason, /動いていません/)
  assert.ok(allEnded(stopped))
  // The worker goes away between runs.
  const worker = await startWorker(w)
  const ok = await bot(w)
  assert.equal(ok.code, 0)
  assert.ok(allEnded(ok))
  const stoppedWorker = await stopChild(worker)
  assert.equal(stoppedWorker.ended, true)
  const after = await bot(w)
  assert.equal(after.code, 1)
  assert.match(after.line.reason, /dot_cases_submit が失敗しました/)
  assert.ok(allEnded(after))
  // The MCP server itself dies before answering: it had ended, so it got no signal.
  const crashed = await bot(w, { taskgod: [process.execPath, '-e', 'process.exit(3)'] })
  assert.equal(crashed.code, 1)
  assert.match(crashed.line.reason, /taskgod MCP が途中で終了しました（3）/)
  assert.ok(allEnded(crashed))
  assert.deepEqual(crashed.children[1].signals, [])
  assert.deepEqual(pidSignals, [])
})

test('a taskgod server that ignores SIGTERM is killed after the grace time, and the run fails in time', async () => {
  const w = world()
  const deaf = [process.execPath, '-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"]
  const run = await bot(w, { taskgod: deaf, timeout: 300, grace: 500 })
  assert.equal(run.code, 1)
  assert.match(run.line.reason, /応答しません/)
  const server = run.children[1]
  assert.deepEqual(server.signals, ['SIGTERM', 'SIGKILL'])
  assert.equal(server.ended, true)
  assert.ok(allEnded(run))
  // Timeout 300 ms + grace 500 ms, plus process start-up: well inside 5 seconds.
  assert.ok(run.ms < 5000, `${run.ms} ms`)
  assert.deepEqual(pidSignals, [])
})

test('isolation and cleanup: no real files read or made, no child left running, no pid signalled', async () => {
  const w = world()
  const worker = await startWorker(w)
  const run = await bot(w)
  assert.equal(run.code, 0, run.err)
  assert.equal((await stopChild(worker)).ended, true)
  // The minimal environment carries nothing of the person's setup.
  assert.deepEqual(Object.keys(w.env).sort(), ['HOME', 'LEDGER_FILE', 'ORCHIMERA_RUN_DIR', 'PATH', 'TMPDIR'])
  for (const name of ['.claude.json', '.claude', '.codex', '.orchimera']) assert.equal(existsSync(join(w.home, name)), false, name)
  // Nothing new in the real run folder (the running plugins' sockets).
  assert.deepEqual(existsSync(realRun) ? readdirSync(realRun).sort() : null, realRunBefore)
  // The Bot role saw both of its children (stub, MCP server) end; it has ended itself, and so has the worker.
  assert.ok(allEnded(run))
  assert.equal(run.process.exitCode !== null || run.process.signalCode !== null, true)
  assert.equal(worker.exitCode !== null || worker.signalCode !== null, true)
  // Every child this file started so far has ended.
  assert.ok(children.report().every((entry) => entry.ended))
  assert.deepEqual(pidSignals, [])
  // The temp socket goes with the worker's folder.
  rmSync(w.dir, { recursive: true, force: true })
  assert.equal(existsSync(w.dir), false)
})
