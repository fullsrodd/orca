// CYCLE-038: the real worker (main.mjs activate) under a fake plugin host, wired to the read-only
// chathub evidence. Everything runs in temp folders: a temp HOME whose ~/.claude.json fixture
// points mcpServers.chathub at the made-up stub, a temp run dir for the worker socket, a temp
// legacy userData and calendar folder (empty), a made-up TaskGod API. Notifications are only
// recorded by the fake host. The real taskgod MCP server submits through the real worker socket.
// The owner's ~/.claude.json, chathub, data and OS notifications are never touched.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createChildSet } from '../fixtures/dot-cases/child-cleanup.mjs'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const MAIN = join(REPO, 'plugins/orchimera-taskgod/worker/main.mjs')
const HOST = join(REPO, 'tests/fixtures/dot-cases/fake-host-worker.mjs')
const TASKGOD = join(REPO, 'plugins/orchimera-taskgod/mcp/server.mjs')
const EVIDENCE_STUB = join(REPO, 'tests/fixtures/dot-cases/chathub-evidence-stub.mjs')
// Short names: the worker socket must fit the 104-byte sun_path.
const BASE = process.env.TEST_TMPDIR || tmpdir()
const dirs = []
const children = createChildSet({ graceMs: 3000 })
test.after(async () => {
  await children.stopAll()
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const MIN = 60_000
// A weekday at 13:00 in Tokyo (not quiet hours).
const T0 = Date.parse('2026-11-09T13:00:00+09:00')
const ME = '@me:example.org'
const MARKER = 'MARKER-CHATHUB-ENV-6f1e'

/** A fresh world: temp HOME (with or without the chathub fixture), run dir and the rest. */
function world({ chathub = 'stub', stubMode = 'normal', extraEnv = {}, storage = {} } = {}) {
  const dir = mkdtempSync(join(BASE, 'm'))
  dirs.push(dir)
  const home = join(dir, 'h')
  const run = join(dir, 'r')
  for (const sub of [home, run, join(dir, 'legacy'), join(dir, 'cal')]) mkdirSync(sub, { recursive: true })
  const fixture = join(dir, 'evidence.json')
  writeFileSync(fixture, JSON.stringify({ mode: stubMode, answers: {} }))
  if (chathub === 'stub') {
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          chathub: { command: process.execPath, args: [EVIDENCE_STUB, '--fixture', fixture, '--calls', join(dir, 'calls.jsonl')], env: { CHATHUB_TOKEN: MARKER, STUB_EXPECT_TOKEN: MARKER } },
          other: { command: 'never-run', env: { SECRET: MARKER } }
        }
      })
    )
  } else if (chathub === 'url') {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { chathub: { url: 'https://example.invalid/mcp' } } }))
  }
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    TMPDIR: dir,
    TZ: 'Asia/Tokyo',
    ORCHIMERA_RUN_DIR: run,
    ORCHIMERA_LEGACY_USER_DATA: join(dir, 'legacy'),
    ORCA_DOT_GOOGLE_OAUTH_DIR: join(dir, 'cal'),
    ORCHIMERA_ORCA_CLI: join(dir, 'no-orca-cli'),
    ...extraEnv
  }
  return { dir, home, run, env, fixture, storage }
}

/** The worker under the fake host; send(cmd) resolves its reply; events are collected. */
async function startHost(w) {
  const child = children.add(
    spawn(process.execPath, [HOST], { env: { ...w.env, MAIN_PATH: MAIN, FAKE_NOW: String(T0), FAKE_STORAGE: JSON.stringify(w.storage) }, stdio: ['pipe', 'pipe', 'pipe'] })
  )
  const events = []
  const waiters = []
  let buffer = ''
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
      waiters.splice(0).forEach((wake) => wake())
    }
  })
  const waitFor = async (pick) => {
    const started = Date.now()
    for (;;) {
      const found = events.find(pick)
      if (found) return found
      if (Date.now() - started > 20_000) throw new Error(`timed out; stderr: ${stderr}`)
      await new Promise((resolve) => {
        waiters.push(resolve)
        setTimeout(resolve, 100)
      })
    }
  }
  const send = async (command, key) => {
    const before = events.length
    child.stdin.write(`${JSON.stringify(command)}\n`)
    return waitFor((event, index) => events.indexOf(event) >= before && key in event)
  }
  await waitFor((event) => event.ready)
  return { child, events, send, notices: () => events.filter((e) => e.notify).map((e) => e.notify), logs: () => events.filter((e) => e.log).map((e) => e.log), stderr: () => stderr }
}

/** dot_cases_submit through the real taskgod MCP server and the worker socket. */
async function submit(w, messages) {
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
    return JSON.parse(reply.result.content[0].text)
  } finally {
    await children.stop(server)
  }
}

const T1 = T0 + 6 * MIN
const messages = [
  { source: 'chat', key: '!to-me:example.org', account: 'acc1', messageId: '$m1', at: T1 - 10 * MIN, fromMe: false, text: '確認をお願いします（架空）', title: '本人宛の部屋', sender: 'Botの申告した送信者', addressedToUser: true },
  { source: 'chat', key: '!others:example.org', account: 'acc1', messageId: '$m2', at: T1 - 10 * MIN, fromMe: false, text: '共有です（架空）', title: '他人宛の部屋', sender: '@taro:example.org', addressedToUser: true }
]
const wire = (roomId, id, body, mentioned) => ({
  version: 1, source: 'chat', checkedAt: T1 - MIN, roomId, direct: false, historyComplete: true, fullText: true, upstreamLatestVerified: false, reasons: ['upstream_sync_unverified'],
  owner: { accountId: 'acc1', userId: ME, primaryUserId: ME, verified: true },
  participants: { joined: ['@taro:example.org', ME, '@hanako:example.org'], verified: true },
  events: [{ event_id: id, sender: '@taro:example.org', origin_server_ts: T1 - 10 * MIN, type: 'm.room.message', content: { body, msgtype: 'm.text', 'm.mentions': { user_ids: [mentioned] } } }]
})

/** ready → settle the start tick → +6 min → submit → evidence fixture → tick → status → stop. */
async function scenario(w, { stubMode = 'normal', extraTicks = 0 } = {}) {
  const host = await startHost(w)
  try {
    await host.send({ cmd: 'tick' }, 'ticked')
    await host.send({ cmd: 'advance', ms: 6 * MIN }, 'advanced')
    const submitted = await submit(w, messages)
    assert.equal(submitted.accepted, 2)
    // 'unavailable': the stub answers notification_evidence_unavailable for every read.
    const answers = stubMode === 'unavailable' ? {} : {
      'chathub_messages:!to-me:example.org': wire('!to-me:example.org', '$m1', messages[0].text, ME),
      'chathub_messages:!others:example.org': wire('!others:example.org', '$m2', messages[1].text, '@hanako:example.org')
    }
    writeFileSync(w.fixture, JSON.stringify({ mode: stubMode === 'unavailable' ? 'normal' : stubMode, answers }))
    await host.send({ cmd: 'tick' }, 'ticked')
    // CYCLE-039: more ticks a minute apart, with nothing new to read.
    for (let i = 0; i < extraTicks; i++) {
      await host.send({ cmd: 'advance', ms: MIN }, 'advanced')
      await host.send({ cmd: 'tick' }, 'ticked')
    }
    const { status } = await host.send({ cmd: 'status' }, 'status')
    await host.send({ cmd: 'stop' }, 'stopped')
    await children.stop(host.child)
    const received = host.notices().filter((n) => n.body.includes('本人宛メッセージを取得しました'))
    const deadline = host.notices().filter((n) => n.body.includes('架空の締切'))
    return { host, status, received, deadline }
  } catch (error) {
    await children.stop(host.child)
    throw error
  }
}
const noLeak = (r) => {
  const all = JSON.stringify([r.host.events, r.status]) + r.host.stderr()
  assert.equal(all.includes(MARKER), false, 'no definition value shows')
  assert.equal(all.includes('never-run'), false, 'no other MCP definition shows')
}
const socketGone = (w) => assert.equal(existsSync(join(w.run, 'taskgod.sock')), false)

test('with the chathub definition: one notice to the owner, none to others, beside the deadline notice', async () => {
  const w = world()
  const r = await scenario(w)
  assert.equal(r.received.length, 1, JSON.stringify(r.host.notices()))
  // One notification carries both, the received-request naming the evidence's sender.
  assert.equal(r.received[0], r.deadline[0])
  assert.match(r.received[0].body, /本人宛の部屋で@taro:example\.orgから本人宛メッセージを取得しました。/)
  assert.equal(r.received[0].body.includes('他人宛の部屋'), false)
  assert.equal(r.received[0].body.includes('Botの申告した送信者'), false)
  assert.deepEqual(r.status.receivedRequestIdentity, { verifier: 'chathub-evidence', reason: 'chathub_definition_resolved' })
  // Only allowlisted reads with evidence:true reached the stub.
  const calls = readFileSync(join(w.dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual([...new Set(calls.map((c) => `${c.name}:${c.evidence}`))], ['chathub_messages:true'])
  noLeak(r)
  socketGone(w)
})

test('no chathub definition (and env, storage or input that claim otherwise): no received-request notice; the deadline notice still goes out', async () => {
  const w = world({
    chathub: 'none',
    extraEnv: { ORCHIMERA_IDENTITY_VERIFIER: 'fake', ORCHIMERA_ASSUME_VERIFIED: '1', CHATHUB_CONFIG: join(BASE, 'elsewhere.json') },
    storage: { identityVerifier: 'fake', identityEvidence: { verified: true } }
  })
  const r = await scenario(w)
  assert.equal(r.received.length, 0)
  assert.equal(r.deadline.length, 1)
  // No ~/.claude.json in the temp HOME at all.
  assert.deepEqual(r.status.receivedRequestIdentity, { verifier: 'unverified', reason: 'config_unavailable' })
  socketGone(w)
})

test('a url-type chathub definition is not used: unverified with its reason, no notice', async () => {
  const w = world({ chathub: 'url' })
  const r = await scenario(w)
  assert.equal(r.received.length, 0)
  assert.equal(r.deadline.length, 1)
  assert.deepEqual(r.status.receivedRequestIdentity, { verifier: 'unverified', reason: 'chathub_not_stdio' })
  socketGone(w)
})

// A hanging stub (timeouts) is covered with short limits in chathub-evidence.test.mjs; here it would
// only cost the worker's real 20 s per read.
test('the chathub stub fails (crash, or no evidence): every message unverified, no notice; the deadline notice still goes out', async () => {
  for (const stubMode of ['crash', 'unavailable']) {
    const w = world()
    const r = await scenario(w, { stubMode })
    assert.equal(r.received.length, 0, stubMode)
    assert.equal(r.deadline.length, 1, stubMode)
    assert.equal(r.status.receivedRequestIdentity.verifier, 'chathub-evidence')
    noLeak(r)
    socketGone(w)
  }
})

// The loop's order and failure handling, with a fake evidence object (no process) ---------------
const { createDeadlineLoop, RINGING_KEY } = await import(join(REPO, 'plugins/orchimera-taskgod/worker/deadline-loop.mjs'))
const { CASE_LEDGER_KEY, ingestCaseMessages, validateCaseMessage } = await import(join(REPO, 'plugins/orchimera-taskgod/worker/case-ledger.mjs'))

function loopWorld(identityEvidence, extra = {}, raw = messages[0], submittedAt = T1 - MIN) {
  const at = T1
  const cases = ingestCaseMessages([], [{ ...validateCaseMessage(raw).message, submittedAt }], submittedAt)
  const storage = new Map([[CASE_LEDGER_KEY, { version: 1, cases }], [RINGING_KEY, true]])
  const sent = []
  const loop = createDeadlineLoop({
    client: {
      load: async () => ({ api: 'x' }),
      readTasks: async (now) => ({ result: { kind: 'ok', tasks: [{ id: 't1', title: '架空の締切', status: 'doing', due: new Date(T1 + 20 * 60 * MIN).toISOString() }], at: now }, fresh: true })
    },
    storage: { get: async (key) => structuredClone(storage.get(key) ?? null), set: async (key, value) => void storage.set(key, structuredClone(value)) },
    notify: async (m) => void sent.push(m),
    now: () => at,
    hour: () => 13,
    ...(identityEvidence ? { identityEvidence } : {}),
    ...extra
  })
  return { loop, sent }
}
const verifiedOwner = () => ({ verified: true, addressedToUser: true, evidenceAt: T1 - 10 * MIN, personalReplyObserved: false, sender: '@taro:example.org' })

test('loop: the verifier is used only after prepare has finished', async () => {
  const order = []
  let release
  const evidence = {
    prepare: () => new Promise((resolve) => (release = () => (order.push('prepared'), resolve()))),
    verifier: (...args) => (order.push('verifier'), verifiedOwner(...args))
  }
  const { loop, sent } = loopWorld(evidence)
  const ticking = loop.tick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(order, [])
  release()
  await ticking
  assert.deepEqual(order.slice(0, 2), ['prepared', 'verifier'])
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /本人宛メッセージを取得しました/)
  assert.match(sent[0].text, /架空の締切/)
})

test('loop: a prepare that fails or runs out of time leaves every message unverified; the tick goes on', async () => {
  for (const prepare of [async () => { throw new Error('x') }, () => new Promise(() => {})]) {
    let asked = 0
    const { loop, sent } = loopWorld({ prepare, verifier: () => (asked += 1, verifiedOwner()) }, { prepareTimeoutMs: 50 })
    assert.equal(await loop.tick(), 'sent')
    assert.equal(asked, 0)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text.includes('本人宛メッセージ'), false)
    assert.match(sent[0].text, /架空の締切/)
  }
})

test('loop: identity evidence only as an own property (a polluted prototype is ignored)', async () => {
  Object.prototype.identityEvidence = { prepare: async () => {}, verifier: verifiedOwner }
  try {
    const { loop, sent } = loopWorld(null)
    await loop.tick()
    assert.equal(sent.length, 1)
    assert.equal(sent[0].text.includes('本人宛メッセージ'), false)
  } finally {
    delete Object.prototype.identityEvidence
  }
  assert.equal('identityEvidence' in {}, false)
})

// CYCLE-039: chathub is read only for what still needs it --------------------------------------
test('fake host: further ticks a minute apart start no more reads; still one notice to the owner, none to others', async () => {
  const w = world()
  const r = await scenario(w, { extraTicks: 3 })
  const calls = readFileSync(join(w.dir, 'calls.jsonl'), 'utf8').trim().split('\n')
  // One read per room, on the tick after the submission only (the owner's message is then notified,
  // the other room's result is still usable).
  assert.equal(calls.length, 2)
  assert.equal(r.received.length, 1)
  assert.match(r.received[0].body, /本人宛の部屋で@taro:example\.orgから/)
  assert.equal(r.host.notices().some((n) => n.body.includes('他人宛の部屋')), false)
  socketGone(w)
})

test('loop: no prepare for notified messages, or for those the ledger alone already stops', async () => {
  let prepares = 0
  const evidence = { prepare: async () => void (prepares += 1), verifier: verifiedOwner }
  // Already notified.
  const notified = loopWorld(evidence)
  await notified.loop.tick()
  assert.equal(prepares, 1)
  await notified.loop.tick()
  assert.equal(prepares, 1, 'the notified message is not read again')
  // The ledger alone stops these: the owner's own, older than 24 h, collection over 30 min, a Mention digest room.
  for (const raw of [
    { ...messages[0], fromMe: true },
    { ...messages[0], at: T1 - 25 * 60 * MIN },
    { ...messages[0], key: '!digest:example.org', title: 'team-MENTIONS' }
  ]) {
    const { loop } = loopWorld(evidence, {}, raw)
    await loop.tick()
  }
  const { loop: stale } = loopWorld(evidence, {}, messages[0], T1 - 31 * MIN)
  await stale.tick()
  assert.equal(prepares, 1)
})

// CYCLE-040: chathub failing as a whole --------------------------------------------------------
test('fake host: chathub failing, a new candidate during its backoff is not read; after recovery one notice to the owner, none to others', async () => {
  const w = world()
  const host = await startHost(w)
  const callCount = () => (existsSync(join(w.dir, 'calls.jsonl')) ? readFileSync(join(w.dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length : 0)
  const late = { source: 'chat', key: '!late:example.org', account: 'acc1', messageId: '$m3', at: T1 - 5 * MIN, fromMe: false, text: '後から来た共有です（架空）', title: '後から来た部屋', sender: '@taro:example.org', addressedToUser: true }
  const step = async (minutes) => {
    if (minutes) await host.send({ cmd: 'advance', ms: minutes * MIN }, 'advanced')
    await host.send({ cmd: 'tick' }, 'ticked')
  }
  try {
    await step(0)
    await host.send({ cmd: 'advance', ms: 6 * MIN }, 'advanced')
    assert.equal((await submit(w, messages)).accepted, 2)
    // chathub answers notification_evidence_unavailable for everything.
    writeFileSync(w.fixture, JSON.stringify({ mode: 'normal', answers: {} }))
    await step(0) // T1: read, fails → chathub blocked until T1+5
    assert.equal(callCount(), 2)
    await host.send({ cmd: 'advance', ms: 2 * MIN }, 'advanced')
    assert.equal((await submit(w, [late])).accepted, 1)
    await step(0) // T1+2: a new candidate, still not read
    await step(1) // T1+3
    assert.equal(callCount(), 2, 'no start during the chathub backoff, new candidate or not')
    await step(2) // T1+5: backoff over, the new one is read (the first two are inside their own 10 minutes) and fails again → blocked until T1+15
    assert.equal(callCount(), 3)
    await step(5) // T1+10: the first two are due, chathub is not
    await step(4) // T1+14
    assert.equal(callCount(), 3)
    writeFileSync(
      w.fixture,
      JSON.stringify({
        mode: 'normal',
        answers: {
          'chathub_messages:!to-me:example.org': wire('!to-me:example.org', '$m1', messages[0].text, ME),
          'chathub_messages:!others:example.org': wire('!others:example.org', '$m2', messages[1].text, '@hanako:example.org'),
          'chathub_messages:!late:example.org': wire('!late:example.org', '$m3', late.text, '@hanako:example.org')
        }
      })
    )
    await step(1) // T1+15: read all three
    assert.equal(callCount(), 6)
    await step(1)
    assert.equal(callCount(), 6)
    await host.send({ cmd: 'stop' }, 'stopped')
    await children.stop(host.child)
  } catch (error) {
    await children.stop(host.child)
    throw error
  }
  const received = host.notices().filter((n) => n.body.includes('本人宛メッセージを取得しました'))
  assert.equal(received.length, 1, JSON.stringify(host.notices()))
  assert.match(received[0].body, /本人宛の部屋で@taro:example\.orgから/)
  assert.equal(host.notices().some((n) => n.body.includes('他人宛の部屋') || n.body.includes('後から来た部屋')), false)
  const all = JSON.stringify(host.events) + host.stderr()
  assert.equal(all.includes(MARKER), false)
  socketGone(w)
})
