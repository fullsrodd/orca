// The (a)-route entry: dot_cases_submit (MCP) → cases_submit (worker socket) → the case ledger.
// Made-up mail and chat messages, fake plugin storage, a fake TaskGod client; the real MCP server
// runs on stdio against a real worker socket in a temp ORCHIMERA_RUN_DIR, never the running
// plugin's. No Chathub, Bot, mail or personal data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { CASE_LEDGER_KEY, CASE_MESSAGE_LIMITS, createCaseLedgerStore, isCaseDirty, validateCaseBatch, validateCaseMessage } from '../../plugins/orchimera-taskgod/worker/case-ledger.mjs'
import { createLedgerHandlers, ledgerSocketPath, serveLedger } from '../../plugins/orchimera-taskgod/worker/ledger-socket.mjs'
import { STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'

const SERVER = fileURLToPath(new URL('../../plugins/orchimera-taskgod/mcp/server.mjs', import.meta.url))
// Short names: the worker socket and its private sibling (+ ".pid.hex") must fit the 104-byte sun_path.
const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'c'))
test.after(() => rmSync(root, { recursive: true, force: true }))

const mail = (id, extra = {}) => ({
  source: 'mail',
  key: 'thread-1',
  messageId: id,
  at: 1_700_000_000_000,
  fromMe: false,
  text: 'お見積りをご確認ください',
  title: '見積の件',
  sender: '取引先 <client@example.com>',
  account: 'me@example.com',
  ...extra
})
const chat = (id, extra = {}) => ({ source: 'chat', key: '!room:example.org', messageId: id, at: '2026-11-09T01:00:00Z', fromMe: true, text: '了解です', title: '開発チーム', ...extra })

function fakeStorage(initial = []) {
  const map = new Map(initial)
  return { map, get: async (key) => structuredClone(map.get(key) ?? null), set: async (key, value) => void map.set(key, structuredClone(value)) }
}
const fakeOrca = { log: () => {}, host: { call: async () => ({}) } }
const fakeClient = { request: async (method, path) => ({ method, path }) }

// The check ----------------------------------------------------------------------------------------
test('required fields: source, key, messageId, at, fromMe (true/false only), text', () => {
  const reasons = (raw) => validateCaseMessage(raw).reasons ?? []
  assert.deepEqual(reasons(mail('m1')), [])
  for (const [name, change, pattern] of [
    ['no fromMe', { fromMe: undefined }, /fromMe/],
    ['fromMe "true"', { fromMe: 'true' }, /fromMe/],
    ['fromMe 1', { fromMe: 1 }, /fromMe/],
    ['no source', { source: 'line' }, /source/],
    ['no key', { key: '' }, /key/],
    ['no messageId', { messageId: undefined }, /messageId/],
    ['no text', { text: undefined }, /text/],
    ['no at', { at: undefined }, /at/],
    ['bad at', { at: 'yesterday' }, /at/],
    ['NaN at', { at: Number.NaN }, /at/]
  ]) {
    const raw = { ...mail('m1'), ...change }
    for (const key of Object.keys(change)) if (change[key] === undefined) delete raw[key]
    assert.match(reasons(raw).join(' '), pattern, name)
  }
  assert.deepEqual(reasons(null), ['メッセージがオブジェクトではありません'])
  assert.equal(validateCaseMessage(chat('c1')).message.at, Date.parse('2026-11-09T01:00:00Z'))
  // Aliases id / from are read; title and sender may be left out.
  const { message } = validateCaseMessage({ source: 'mail', key: 'k', id: 'x', from: '差出人', at: 1, fromMe: false, text: '' })
  assert.deepEqual([message.messageId, message.sender, message.title], ['x', '差出人', ''])
})

test('the dot’s length limits, and reasons that never quote the text', () => {
  const L = CASE_MESSAGE_LIMITS
  assert.deepEqual([L.key, L.messageId, L.title, L.sender, L.text, L.account, L.link, L.perCall], [500, 500, 200, 200, 2000, 256, 500, 200])
  const at = (field, length) => validateCaseMessage(mail('m1', { [field]: 'あ'.repeat(length) }))
  for (const [field, max] of [['key', 500], ['messageId', 500], ['title', 200], ['sender', 200], ['text', 2000], ['account', 256], ['link', 500]]) {
    assert.ok(at(field, max).message, `${field} at ${max}`)
    const over = at(field, max + 1)
    assert.match(over.reasons.join(' '), new RegExp(`${field} が長すぎます（${max}文字まで）`), field)
    assert.ok(!over.reasons.join(' ').includes('あああ'))
  }
})

test('per call at most 200; more is refused as a whole, so nothing is half-taken', () => {
  assert.equal(validateCaseBatch(Array.from({ length: 200 }, (_, i) => mail(`m${i}`))).accepted.length, 200)
  assert.match(validateCaseBatch(Array.from({ length: 201 }, (_, i) => mail(`m${i}`))).error, /200件まで/)
  assert.match(validateCaseBatch('nope').error, /配列/)
})

test('a Bot’s own state or classification is ignored: the case stays unclassified and unreviewed', async () => {
  const store = createCaseLedgerStore(fakeStorage(), () => 1000)
  const claimed = mail('m1', {
    state: 'done',
    classifiedFor: 'm1',
    classifierVersion: 2,
    importance: 9,
    due: '2026-12-01',
    reviewEvidence: { upstreamLatestVerified: true, owner: 'user', identityVerified: true },
    upstreamLatestVerified: true
  })
  assert.deepEqual(Object.keys(validateCaseMessage(claimed).message).sort(), ['account', 'at', 'fromMe', 'key', 'messageId', 'sender', 'source', 'text', 'title'])
  const { cases } = await store.ingest([validateCaseMessage(claimed).message])
  assert.equal(cases[0].state, 'unclassified')
  assert.equal(cases[0].importance, 0)
  assert.equal('reviewEvidence' in cases[0] || 'due' in cases[0] || 'classifiedFor' in cases[0], false)
  assert.equal(isCaseDirty(cases[0]), true)
})

// The worker op --------------------------------------------------------------------------------------
test('worker: cases_submit checks again, takes only the valid ones, and keeps the other ops', async () => {
  const storage = fakeStorage()
  const handlers = createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(storage, () => 5000) })
  assert.deepEqual(Object.keys(handlers), ['ping', 'nativeId', 'ledger', 'cases_submit'])
  // Sent straight to the worker, bypassing the MCP check.
  const reply = await handlers.cases_submit({ messages: [mail('m1'), mail('m2', { fromMe: 'true' }), { ...mail('m3'), text: 'x'.repeat(2001) }] })
  assert.equal(reply.accepted, 1)
  assert.deepEqual(reply.rejected.map((r) => r.index), [1, 2])
  assert.equal(reply.cases, 1)
  assert.deepEqual(storage.map.get(CASE_LEDGER_KEY).cases[0].messages.map((m) => m.id), ['m1'])
  await assert.rejects(handlers.cases_submit({ messages: Array.from({ length: 201 }, (_, i) => mail(`m${i}`)) }), /200件まで/)
  await assert.rejects(createLedgerHandlers(fakeOrca, fakeClient).cases_submit({ messages: [] }), /保存先がありません/)
  // Existing ops behave as before.
  assert.deepEqual(await handlers.ping({}), {})
  await assert.rejects(handlers.ledger({ method: 'DELETE', path: '/x' }), /bad ledger request/)
  assert.deepEqual(await handlers.ledger({ method: 'GET', path: '/guide' }), { result: { method: 'GET', path: '/guide' } })
})

// Separation between profiles or plugins is the host's per-plugin storage; it cannot be shown
// from the plugin side (NOT_VERIFIED, see docs/ACCEPTANCE.md). Only the own key is checked here.
test('storage: its own key beside the deadline record; the socket follows ORCHIMERA_RUN_DIR', async () => {
  const mine = fakeStorage([[STATE_KEY, { version: 1, cases: [], digests: {}, source: {} }]])
  await createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(mine) }).cases_submit({ messages: [mail('m1')] })
  assert.equal(mine.map.get(CASE_LEDGER_KEY).cases.length, 1)
  assert.deepEqual(mine.map.get(STATE_KEY), { version: 1, cases: [], digests: {}, source: {} })
  assert.equal(ledgerSocketPath({ ORCHIMERA_RUN_DIR: '/tmp/x' }), '/tmp/x/taskgod.sock')
})

test('concurrent submissions to one store are applied one after another: nothing accepted is lost', async () => {
  // A storage that answers late, so two read-change-write runs would overlap without the queue.
  const map = new Map()
  const late = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 15))
  const slow = { get: async (key) => late(structuredClone(map.get(key) ?? null)), set: async (key, value) => late(void map.set(key, structuredClone(value))) }
  const handlers = createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(slow) })
  const [a, b] = await Promise.all([
    handlers.cases_submit({ messages: [mail('A', { key: 'thread-a' })] }),
    handlers.cases_submit({ messages: [mail('B', { key: 'thread-b' })] })
  ])
  assert.deepEqual([a.added, b.added], [1, 1])
  assert.deepEqual(map.get(CASE_LEDGER_KEY).cases.map((c) => c.id).sort(), ['mail:thread-a', 'mail:thread-b'])
  // A failed update does not block the next one.
  const store = createCaseLedgerStore({ get: async () => null, set: async () => { throw new Error('disk full') } })
  await assert.rejects(store.ingest([validateCaseMessage(mail('x')).message]), /disk full/)
  await assert.rejects(store.ingest([validateCaseMessage(mail('y')).message]), /disk full/)
})

test('accepted is not added: resends and Mention digest rooms are reported as not taken, with the reason', async () => {
  const storage = fakeStorage()
  const handlers = createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(storage) })
  const first = await handlers.cases_submit({ messages: [mail('m1'), chat('c1', { title: 'team-MENTIONS' }), mail('m1')] })
  assert.deepEqual([first.accepted, first.added, first.updated], [3, 1, 0])
  assert.deepEqual(first.notTaken, [
    { index: 1, reason: 'Mention digest の部屋は案件にしません' },
    { index: 2, reason: '既に入っています（再送）' }
  ])
  const again = await handlers.cases_submit({ messages: [mail('m1'), mail('m1', { text: '全文の本文' })] })
  assert.deepEqual([again.accepted, again.added, again.updated, again.notTaken.length], [2, 0, 1, 1])
})

// End to end: the real MCP server on stdio, a real worker socket in a temp run dir ----------------
function mcp(runDir) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ORCHIMERA_RUN_DIR: runDir }, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  const waiting = new Map()
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const reply = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      waiting.get(reply.id)?.(reply)
    }
  })
  let next = 1
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = next++
      waiting.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const submit = async (messages) => {
    const reply = await request('tools/call', { name: 'dot_cases_submit', arguments: { messages } })
    const text = reply.result.content[0].text
    return { isError: reply.result.isError === true, text, body: reply.result.isError ? null : JSON.parse(text) }
  }
  return { child, request, submit, close: () => child.kill() }
}

async function startWorker(runDir, storage) {
  // serveLedger now resolves once it owns the socket (and rejects when it cannot).
  const stop = await serveLedger(fakeOrca, fakeClient, { cases: createCaseLedgerStore(storage, () => 9000), env: { ORCHIMERA_RUN_DIR: runDir } })
  assert.ok(existsSync(ledgerSocketPath({ ORCHIMERA_RUN_DIR: runDir })))
  return stop
}

test('end to end: MCP → worker socket → ledger; resends add nothing; invalid ones are refused with reasons', async () => {
  const runDir = mkdtempSync(join(root, 'r'))
  const storage = fakeStorage()
  const stop = await startWorker(runDir, storage)
  const client = mcp(runDir)
  try {
    const tools = await client.request('tools/list', {})
    assert.ok(tools.result.tools.some((t) => t.name === 'dot_cases_submit'))
    const first = await client.submit([mail('m1'), chat('c1'), { ...mail('m2'), fromMe: undefined }, mail('m3', { sender: 'x'.repeat(201) })])
    assert.deepEqual([first.body.accepted, first.body.added, first.body.notTaken], [2, 2, 0])
    assert.equal(first.body.rejected, 2)
    assert.deepEqual(first.body.reasons.map((r) => r.index), [2, 3])
    assert.match(first.body.reasons[0].reasons.join(' '), /fromMe/)
    assert.equal(first.body.cases, 2)
    assert.ok(!first.text.includes('お見積り'), 'no text echoed back')
    const again = await client.submit([{ ...mail('z'), fromMe: 'true' }, mail('m1'), chat('c1')])
    assert.deepEqual([again.body.accepted, again.body.added, again.body.notTaken, again.body.rejected, again.body.cases], [2, 0, 2, 1, 2])
    // Indexes are the caller's own positions.
    assert.deepEqual(again.body.notTakenReasons.map((r) => [r.index, r.reason]), [[1, '既に入っています（再送）'], [2, '既に入っています（再送）']])
    assert.deepEqual(again.body.reasons.map((r) => r.index), [0])
    const stored = storage.map.get(CASE_LEDGER_KEY).cases
    assert.deepEqual(stored.map((c) => [c.id, c.messages.length]).sort(), [['chat:!room:example.org', 1], ['mail:thread-1', 1]])
    const tooMany = await client.submit(Array.from({ length: 201 }, (_, i) => mail(`b${i}`)))
    assert.equal(tooMany.isError, true)
    assert.match(tooMany.text, /200件まで/)
    // Existing tool still answers through the same socket (ledger op), unchanged.
    const guide = await client.request('tools/call', { name: 'ledger_guide', arguments: {} })
    assert.deepEqual(JSON.parse(guide.result.content[0].text), { method: 'GET', path: '/guide' })
  } finally {
    client.close()
    await stop()
  }
})

test('addressedToUser: true/false only, kept as an unverified claim; submittedAt is the worker’s own time', async () => {
  assert.equal(validateCaseMessage(mail('m1', { addressedToUser: true })).message.addressedToUserClaim, true)
  assert.equal(validateCaseMessage(mail('m1', { addressedToUser: false })).message.addressedToUserClaim, false)
  assert.equal('addressedToUserClaim' in validateCaseMessage(mail('m1')).message, false)
  for (const bad of ['true', 1, {}, null]) assert.match(validateCaseMessage(mail('m1', { addressedToUser: bad })).reasons.join(' '), /addressedToUser/)
  // A Bot cannot set the stored fields itself.
  const forged = validateCaseMessage(mail('m1', { addressedToUserClaim: true, submittedAt: 1, identityVerified: true })).message
  assert.equal('addressedToUserClaim' in forged || 'submittedAt' in forged || 'identityVerified' in forged, false)
  const storage = fakeStorage()
  const handlers = createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(storage, () => 5000), now: () => 7000 })
  const reply = await handlers.cases_submit({ messages: [mail('m1', { addressedToUser: true, submittedAt: 1 }), mail('m2', { addressedToUser: 'yes' }), mail('m3'), mail('m4', { addressedToUser: null })] })
  assert.equal(reply.accepted, 2)
  assert.deepEqual(reply.rejected.map((r) => r.index), [1, 3])
  assert.deepEqual(reply.addressedToUserClaims, { count: 1, status: 'unverified' })
  const stored = storage.map.get(CASE_LEDGER_KEY).cases[0].messages
  assert.deepEqual(stored.map((m) => [m.id, m.addressedToUserClaim, m.submittedAt]), [['m1', true, 7000], ['m3', undefined, 7000]])
  // A same-content resend is not added again and changes nothing (dedupe unchanged): the first receipt time and claim stay.
  const again = await createLedgerHandlers(fakeOrca, fakeClient, { cases: createCaseLedgerStore(storage, () => 5000), now: () => 9000 }).cases_submit({ messages: [mail('m1', { addressedToUser: false })] })
  assert.deepEqual([again.accepted, again.added], [1, 0])
  assert.deepEqual(storage.map.get(CASE_LEDGER_KEY).cases[0].messages.map((m) => [m.id, m.addressedToUserClaim, m.submittedAt]), [['m1', true, 7000], ['m3', undefined, 7000]])
})

test('end to end: the MCP tool refuses a non-boolean addressedToUser and reports claims as unverified', async () => {
  const runDir = mkdtempSync(join(root, 'r'))
  const storage = fakeStorage()
  const stop = await startWorker(runDir, storage)
  const client = mcp(runDir)
  try {
    const tools = await client.request('tools/list', {})
    const schema = tools.result.tools.find((t) => t.name === 'dot_cases_submit').inputSchema
    assert.equal(JSON.stringify(schema).includes('"addressedToUser":{"type":"boolean"'), true)
    const result = await client.submit([mail('m1', { addressedToUser: true }), mail('m2', { addressedToUser: 'true' }), mail('m3', { addressedToUser: null })])
    assert.deepEqual([result.body.accepted, result.body.rejected], [1, 2])
    assert.deepEqual(result.body.reasons.map((r) => r.index), [1, 2])
    assert.deepEqual(result.body.addressedToUserClaims, { count: 1, status: 'unverified' })
    assert.equal(storage.map.get(CASE_LEDGER_KEY).cases[0].messages[0].addressedToUserClaim, true)
  } finally {
    client.close()
    await stop()
  }
})

test('end to end: with the worker stopped the tool reports an error, never "0 taken"', async () => {
  const runDir = mkdtempSync(join(root, 'r'))
  const client = mcp(runDir)
  try {
    const result = await client.submit([mail('m1')])
    assert.equal(result.isError, true)
    assert.match(result.text, /動いていません|応答しません/)
  } finally {
    client.close()
  }
})
