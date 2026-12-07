// Read-only identity/addressee evidence against a MADE-UP chathub (fixtures/dot-cases/
// chathub-evidence-stub.mjs over stdio). No real chathub, config, account or message. Marker
// values stand in for secrets in command, args and env, and must never show in a result, a log,
// an error or the server's stderr pass-through.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { inspect } from 'node:util'
import { fileURLToPath } from 'node:url'
import {
  createChathubIdentityVerifier,
  createChathubReader,
  READ_TOOLS,
  requestFor,
  verifyChatEvidence,
  verifyMailEvidence
} from '../../plugins/orchimera-taskgod/worker/chathub-evidence.mjs'
import { resolveChathubLaunch } from '../../plugins/orchimera-taskgod/worker/chathub-launch.mjs'
import { ingestCaseMessages, validateCaseMessage } from '../../plugins/orchimera-taskgod/worker/case-ledger.mjs'
import { receivedRequestNotices } from '../../plugins/orchimera-taskgod/worker/case-notices.mjs'

const STUB = fileURLToPath(new URL('../fixtures/dot-cases/chathub-evidence-stub.mjs', import.meta.url))
const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'evid-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
const MIN = 60_000
const NOW = new Date(2026, 10, 9, 13).getTime()
const ME_CHAT = '@me:example.org'
const ME_MAIL = 'me@example.invalid'
const ROOM = '!room1:example.org'
const THREAD = 'acct1~t1'
const SECRET = { cmd: 'MARKER-CMD-3c1d', arg: 'MARKER-ARG-8e2f', env: 'MARKER-ENV-b7a4' }

// Ledger cases as the worker stores them (checked, with its own receipt time).
const chatMsg = (id, extra = {}) => ({ source: 'chat', key: ROOM, account: 'acc1', messageId: id, at: NOW - 10 * MIN, fromMe: false, text: `発言${id}（架空）`, title: '開発チーム', sender: '@taro:example.org', ...extra })
const mailMsg = (id, extra = {}) => ({ source: 'mail', key: THREAD, account: ME_MAIL, messageId: id, at: NOW - 10 * MIN, fromMe: false, text: `本文${id}（架空）`, title: '見積の件', sender: '架空商事 <taro@example.invalid>', ...extra })
const ledger = (raws) => ingestCaseMessages([], raws.map((raw) => ({ ...validateCaseMessage(raw).message, submittedAt: NOW - 5 * MIN })), NOW - 5 * MIN)

// Evidence as chathub returns it (structuredContent version 1).
const event = (id, extra = {}, content = {}) => ({
  event_id: id,
  sender: '@taro:example.org',
  origin_server_ts: NOW - 10 * MIN,
  type: 'm.room.message',
  content: { body: `発言${id}（架空）`, msgtype: 'm.text', ...content },
  ...extra
})
const chatWire = (events, extra = {}) => ({
  version: 1,
  source: 'chat',
  checkedAt: NOW - MIN,
  owner: { accountId: 'acc1', userId: ME_CHAT, primaryUserId: ME_CHAT, verified: true },
  roomId: ROOM,
  events,
  participants: { joined: ['@taro:example.org', ME_CHAT, '@hanako:example.org'], verified: true },
  direct: false,
  historyComplete: true,
  fullText: true,
  upstreamLatestVerified: false,
  reasons: ['upstream_sync_unverified'],
  ...extra
})
const mailItem = (id, extra = {}) => ({ id, from: '架空商事 <taro@example.invalid>', to: ME_MAIL, at: NOW - 10 * MIN, text: `本文${id}（架空）`, bodyLoaded: true, ...extra })
const mailWire = (messages, extra = {}) => ({
  version: 1,
  source: 'mail',
  checkedAt: NOW - MIN,
  account: { id: 'acct1', email: ME_MAIL },
  threadId: THREAD,
  messages,
  inventory: { ids: messages.map((m) => m.id).sort(), stable: true, complete: true, scope: 'authenticated_backend_thread' },
  fullText: true,
  historyComplete: true,
  upstreamLatestVerified: false,
  reasons: ['upstream_sync_unverified'],
  attachmentsVerified: false,
  ...extra
})
const one = (map, id) => {
  const r = map.get(id)
  return { verified: r.verified, addressedToUser: r.addressedToUser, reasons: r.reasons }
}
const mention = (id) => event(id, {}, { 'm.mentions': { user_ids: [ME_CHAT] } })

// The rules, without a process ------------------------------------------------------------------
test('chat: a mention or a verified DM of the owner is verified and addressed; others are not', () => {
  const [entry] = ledger([chatMsg('$m1'), chatMsg('$m2'), chatMsg('$m3'), chatMsg('$m4')])
  const formatted = event('$m3', {}, { formatted_body: `<a href="https://matrix.to/#/${ME_CHAT}">me</a> 確認を（架空）` })
  const wire = chatWire([mention('$m1'), event('$m2', {}, { 'm.mentions': { user_ids: ['@hanako:example.org'] } }), formatted, event('$m4', {}, { formatted_body: `<a href="https://matrix.to/#/${ME_CHAT}">me</a><a href="https://matrix.to/#/@hanako:example.org">h</a>` })])
  const r = verifyChatEvidence(entry, entry.messages, wire, NOW)
  assert.deepEqual(one(r, '$m1'), { verified: true, addressedToUser: true, reasons: ['upstream_sync_unverified'] })
  assert.deepEqual(one(r, '$m2'), { verified: true, addressedToUser: false, reasons: ['upstream_sync_unverified'] })
  assert.equal(one(r, '$m3').addressedToUser, true, 'formatted_body naming only the owner')
  assert.equal(one(r, '$m4').addressedToUser, false, 'formatted_body naming two people')
  // A direct room of exactly the owner and the sender.
  const dm = chatWire([event('$m1')], { direct: true, participants: { joined: ['@taro:example.org', ME_CHAT], verified: true } })
  assert.equal(one(verifyChatEvidence(entry, [entry.messages[0]], dm, NOW), '$m1').addressedToUser, true)
  for (const variant of [{ direct: false }, { participants: { joined: ['@taro:example.org', ME_CHAT], verified: false } }, { participants: { joined: ['@taro:example.org', ME_CHAT, '@x:example.org'], verified: true } }]) {
    assert.equal(one(verifyChatEvidence(entry, [entry.messages[0]], { ...dm, ...variant }, NOW), '$m1').addressedToUser, false, JSON.stringify(variant))
  }
})

test('chat: each failure is unverified with its reason', () => {
  const [entry] = ledger([chatMsg('$m1')])
  const m = entry.messages
  const reason = (wire, now = NOW, target = entry) => one(verifyChatEvidence(target, target.messages, wire, now), '$m1')
  assert.deepEqual(reason(chatWire([event('$other')])), { verified: false, addressedToUser: false, reasons: ['mcp_chat_original_missing'] })
  assert.deepEqual(reason(chatWire([mention('$m1')], { roomId: '!other:example.org' })).reasons, ['mcp_chat_binding_changed'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { owner: { accountId: 'acc2', userId: ME_CHAT, primaryUserId: ME_CHAT, verified: true } })).reasons, ['mcp_chat_binding_changed'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { owner: { accountId: 'acc1', userId: ME_CHAT, primaryUserId: '@alt:example.org', verified: true } })).reasons, ['mcp_chat_binding_changed'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { owner: { accountId: 'acc1', userId: ME_CHAT, primaryUserId: ME_CHAT, verified: false } })).reasons, ['mcp_evidence_shape_invalid'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { checkedAt: NOW - 30 * MIN - 1 })).reasons, ['mcp_evidence_stale'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { checkedAt: NOW + 1 })).reasons, ['mcp_evidence_stale'])
  assert.equal(reason(chatWire([mention('$m1')], { checkedAt: NOW - 30 * MIN })).verified, true)
  assert.deepEqual(reason(chatWire([event('$m1', {}, { body: '別の本文', 'm.mentions': { user_ids: [ME_CHAT] } })])).reasons, ['original_body_changed'])
  assert.deepEqual(reason(chatWire([mention('$m1')], { fullText: false })).reasons, ['full_text_missing'])
  assert.deepEqual(reason(chatWire([mention('$m1'), event('$e', {}, { 'm.relates_to': { rel_type: 'm.replace', event_id: '$m1' } })])).reasons, ['chat_original_edit_observed'])
  assert.deepEqual(reason(chatWire([mention('$m1'), mention('$m1')])).reasons, ['mcp_chat_original_missing'])
  for (const bad of [null, 'x', {}, { ...chatWire([]), version: 2 }, { ...chatWire([]), upstreamLatestVerified: true }, chatWire([{ ...mention('$m1'), event_id: 'm1' }])]) {
    assert.deepEqual(reason(bad).reasons, ['mcp_evidence_shape_invalid'])
  }
  void m
})

test('mail: To with exactly the owner is addressed; several To, Cc only, someone else, or the owner as sender are not', () => {
  const [entry] = ledger([mailMsg('acct1~m1'), mailMsg('acct1~m2'), mailMsg('acct1~m3'), mailMsg('acct1~m4')])
  const wire = mailWire([
    mailItem('acct1~m1'),
    mailItem('acct1~m2', { to: `${ME_MAIL}, other@example.invalid` }),
    mailItem('acct1~m3', { to: 'other@example.invalid', cc: ME_MAIL }),
    mailItem('acct1~m4', { from: ME_MAIL, to: ME_MAIL })
  ])
  const r = verifyMailEvidence(entry, entry.messages, wire, NOW)
  assert.deepEqual(one(r, 'acct1~m1'), { verified: true, addressedToUser: true, reasons: ['upstream_sync_unverified'] })
  for (const id of ['acct1~m2', 'acct1~m3', 'acct1~m4']) assert.deepEqual([one(r, id).verified, one(r, id).addressedToUser], [true, false], id)
})

test('mail: each failure is unverified with its reason', () => {
  const [entry] = ledger([mailMsg('acct1~m1')])
  const reason = (wire, now = NOW) => one(verifyMailEvidence(entry, entry.messages, wire, now), 'acct1~m1').reasons
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1')], { threadId: 'acct1~t2' })), ['mcp_mail_binding_changed'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1')], { account: { id: 'acct1', email: 'someone@example.invalid' } })), ['mcp_mail_binding_changed'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1')], { account: { id: 'acct9', email: ME_MAIL } })), ['mcp_mail_binding_changed'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1')], { checkedAt: NOW - 31 * MIN })), ['mcp_evidence_stale'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m9')])), ['mcp_original_missing'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1', { text: '書き換えた本文' })])), ['original_body_changed'])
  assert.deepEqual(reason({ ...mailWire([mailItem('acct1~m1')]), inventory: { ids: ['acct1~m1', 'acct1~mX'], stable: true, complete: true, scope: 'authenticated_backend_thread' } }), ['mcp_mail_inventory_unverified'])
  assert.deepEqual(reason(mailWire([mailItem('acct1~m1')], { historyComplete: false })), ['mcp_mail_inventory_unverified'])
  for (const bad of [undefined, mailWire([]), mailWire([mailItem('acct1~m1', { bodyLoaded: false })]), { ...mailWire([mailItem('acct1~m1')]), attachmentsVerified: true }]) {
    assert.deepEqual(reason(bad), ['mcp_evidence_shape_invalid'])
  }
})

test('requests come from the ledger case only, normalised', () => {
  assert.deepEqual(requestFor({ source: 'mail', key: THREAD, account: ME_MAIL }), { tool: 'chathub_mail_thread', args: { thread_id: THREAD, max_messages: 50, body_chars: 4000, account_id: 'acct1' } })
  assert.deepEqual(requestFor({ source: 'chat', key: ROOM, account: 'acc1' }), { tool: 'chathub_messages', args: { roomId: ROOM, account_id: 'acc1', limit: 100 } })
  for (const bad of [{ source: 'mail', key: 'thread-a1', account: ME_MAIL }, { source: 'mail', key: THREAD, account: 'no-at' }, { source: 'chat', key: 'room', account: 'acc1' }, { source: 'chat', key: ROOM, account: 'a b' }, { source: 'task', key: 'x' }]) {
    assert.equal(requestFor(bad), null, JSON.stringify(bad))
  }
})

// Through a made-up chathub process ------------------------------------------------------------
let n = 0
/** A temp config whose chathub definition runs the stub with marker values in command, args and env. */
function world(fixture) {
  const dir = mkdtempSync(join(root, 'w'))
  const fixtureFile = join(dir, 'fixture.json')
  const callsFile = join(dir, 'calls.jsonl')
  writeFileSync(fixtureFile, JSON.stringify(fixture))
  // The command's own name carries a marker: a symlink to node.
  const command = join(dir, `node-${SECRET.cmd}`)
  symlinkSync(process.execPath, command)
  const configPath = join(dir, `claude${n++}.json`)
  writeFileSync(
    configPath,
    JSON.stringify({ mcpServers: { chathub: { command, args: [STUB, '--fixture', fixtureFile, '--calls', callsFile, '--marker', SECRET.arg], env: { CHATHUB_TOKEN: SECRET.env, STUB_EXPECT_TOKEN: SECRET.env } }, other: { command: 'x', env: { K: 'MARKER-OTHER' } } } })
  )
  const readers = []
  const logs = []
  const clock = { now: NOW }
  const make = (options = {}) =>
    createChathubIdentityVerifier({
      resolveLaunch: () => resolveChathubLaunch({ configPath }),
      createReader: (launch) => {
        const reader = createChathubReader({ launch, callTimeoutMs: options.callTimeoutMs ?? 5_000, graceMs: 1_000 })
        readers.push(reader)
        return reader
      },
      now: () => clock.now,
      log: (m) => logs.push(m),
      ...options
    })
  const calls = () => (existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  const setFixture = (next) => writeFileSync(fixtureFile, JSON.stringify(next))
  return { make, readers, logs, calls, clock, setFixture, configPath }
}
const allEnded = (readers) => readers.every((r) => { const c = r.child(); return !c || c.exitCode !== null || c.signalCode !== null })
const noSecrets = (...values) => {
  for (const value of values) {
    const text = typeof value === 'string' ? value : inspect(value, { depth: 20 }) + JSON.stringify(value ?? null)
    for (const secret of Object.values(SECRET)) assert.equal(text.includes(secret), false, `${secret} leaked`)
  }
}

test('stub: verified and addressed (chat mention, chat DM, mail To) lead to a received-request notice', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const dmCase = ledger([chatMsg('$d1', { key: '!dm:example.org' })])[0]
  const mail = ledger([mailMsg('acct1~m1')])[0]
  const w = world({
    answers: {
      [`chathub_messages:${ROOM}`]: chatWire([mention('$m1')]),
      'chathub_messages:!dm:example.org': chatWire([event('$d1')], { roomId: '!dm:example.org', direct: true, participants: { joined: ['@taro:example.org', ME_CHAT], verified: true } }),
      [`chathub_mail_thread:${THREAD}`]: mailWire([mailItem('acct1~m1')])
    }
  })
  const v = w.make()
  const summary = await v.prepare([chat, dmCase, mail])
  assert.deepEqual(summary, { checked: 3, verified: 3, calls: 3 })
  for (const [entry, m, sender] of [[chat, chat.messages[0], '@taro:example.org'], [dmCase, dmCase.messages[0], '@taro:example.org'], [mail, mail.messages[0], '架空商事 <taro@example.invalid>']]) {
    assert.deepEqual(v.verifier(entry, m), { verified: true, addressedToUser: true, reasons: ['upstream_sync_unverified'], evidenceAt: NOW - 10 * MIN, personalReplyObserved: false, sender })
  }
  assert.equal(receivedRequestNotices([chat, dmCase, mail], { now: NOW, hour: 13, identityVerifier: v.verifier }).length, 3)
  // Only allowlisted reads, always with evidence:true, the definition's env arrived, the pane key blanked.
  assert.deepEqual(w.calls().map((c) => [c.name, c.evidence, c.envMarkerArrived, c.paneKey]).sort(), [
    ['chathub_mail_thread', true, true, ''],
    ['chathub_messages', true, true, ''],
    ['chathub_messages', true, true, '']
  ])
  assert.ok(allEnded(w.readers))
  noSecrets(summary, w.logs, v.verifier(chat, chat.messages[0]))
})

test('stub: no evidence, text only, wrong shape, timeout, crash, garbage and a failed launch are all unverified with a reason', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const run = async (fixture, options) => {
    const w = world(fixture)
    const v = w.make(options)
    await v.prepare([chat])
    const result = v.verifier(chat, chat.messages[0])
    assert.ok(allEnded(w.readers), 'child ended')
    noSecrets(result, w.logs)
    return result
  }
  assert.deepEqual(await run({ answers: {} }), { verified: false, addressedToUser: false, reasons: ['mcp_evidence_unavailable'] })
  assert.deepEqual((await run({ answers: { [`chathub_messages:${ROOM}`]: { $unavailable: true } } })).reasons, ['mcp_evidence_unavailable'])
  assert.deepEqual((await run({ answers: { [`chathub_messages:${ROOM}`]: { $textOnly: true } } })).reasons, ['mcp_evidence_unavailable'])
  assert.deepEqual((await run({ answers: { [`chathub_messages:${ROOM}`]: { version: 1 } } })).reasons, ['mcp_evidence_shape_invalid'])
  assert.deepEqual((await run({ mode: 'hang', answers: {} }, { callTimeoutMs: 300 })).reasons, ['mcp_call_timeout'])
  assert.deepEqual((await run({ mode: 'garbage', answers: {} }, { callTimeoutMs: 300 })).reasons, ['mcp_call_timeout'])
  assert.deepEqual((await run({ mode: 'crash', answers: {} })).reasons, ['mcp_server_exited'])
  // The whole prepare has a deadline too.
  assert.deepEqual((await run({ mode: 'hang', answers: {} }, { callTimeoutMs: 5_000, deadlineMs: 300 })).reasons, ['mcp_call_timeout'])
  // A command that cannot start: the spawn error (which names the command) is not passed on.
  const logs = []
  const v = createChathubIdentityVerifier({
    resolveLaunch: () => ({ ok: true, launch: Object.freeze({ command: `/nonexistent/${SECRET.cmd}`, args: [SECRET.arg], env: { CHATHUB_TOKEN: SECRET.env } }) }),
    createReader: (launch) => createChathubReader({ launch, callTimeoutMs: 2_000, graceMs: 200 }),
    now: () => NOW,
    log: (m) => logs.push(m)
  })
  await v.prepare([chat])
  assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['mcp_launch_failed'])
  noSecrets(logs)
  // No definition at all.
  const none = createChathubIdentityVerifier({ resolveLaunch: () => ({ ok: false, reason: 'chathub_not_configured' }), now: () => NOW })
  await none.prepare([chat])
  assert.deepEqual(none.verifier(chat, chat.messages[0]).reasons, ['chathub_not_configured'])
})

test('stub: only the allowlisted reads can be called; a send tool is refused before anything is sent', async () => {
  assert.deepEqual([...READ_TOOLS], ['chathub_messages', 'chathub_mail_accounts', 'chathub_mail_thread', 'chathub_mail_message', 'chathub_sync_audit'])
  const w = world({ answers: {} })
  const launch = resolveChathubLaunch({ configPath: w.configPath }).launch
  const reader = createChathubReader({ launch, callTimeoutMs: 2_000, graceMs: 500 })
  try {
    for (const name of ['chathub_send_message', 'chathub_draft_propose', 'chathub_line_send_message', 'chathub_mark_read', 'tools/list']) {
      await assert.rejects(reader.call(name, { roomId: ROOM, text: 'x' }), (e) => e.code === 'mcp_read_tool_refused')
    }
    await assert.rejects(reader.call('chathub_messages', { roomId: ROOM }), (e) => e.code === 'mcp_evidence_unavailable')
  } finally {
    await reader.close()
  }
  assert.deepEqual(w.calls().map((c) => c.name), ['chathub_messages'])
  assert.ok(allEnded([reader]))
})

test('stub: past the limits nothing more is read; those messages stay unverified', async () => {
  const a = ledger([chatMsg('$a1', { at: NOW - 5 * MIN })])[0]
  const b = ledger([chatMsg('$b1', { key: '!b:example.org', at: NOW - 9 * MIN }), chatMsg('$b2', { key: '!b:example.org', at: NOW - 8 * MIN })])[0]
  const w = world({ answers: { [`chathub_messages:${ROOM}`]: chatWire([mention('$a1')]), 'chathub_messages:!b:example.org': chatWire([mention('$b1'), mention('$b2')], { roomId: '!b:example.org' }) } })
  // One case per prepare: the newest (a) is read, b is not.
  const v = w.make({ maxCases: 1 })
  assert.deepEqual(await v.prepare([b, a]), { checked: 3, verified: 1, calls: 1 })
  assert.equal(v.verifier(a, a.messages[0]).verified, true)
  assert.deepEqual(v.verifier(b, b.messages[0]).reasons, ['not_checked_limit'])
  // Two messages in all: b gets one of its two read.
  const v2 = w.make({ maxMessages: 2 })
  await v2.prepare([a, b])
  assert.equal([...b.messages].filter((m) => v2.verifier(b, m).verified).length, 1)
  assert.ok(b.messages.some((m) => v2.verifier(b, m).reasons[0] === 'not_checked_limit'))
  // Old (over 24 h) and own messages are not read at all.
  const old = ledger([chatMsg('$o1', { key: '!o:example.org', at: NOW - 25 * 60 * MIN })])[0]
  const v3 = w.make()
  assert.deepEqual(await v3.prepare([old]), { checked: 0, verified: 0, calls: 0 })
  assert.deepEqual(v3.verifier(old, old.messages[0]).reasons, ['not_checked'])
  assert.ok(allEnded(w.readers))
})

test('cache: a verified result is not reused after the body changes, a failed re-read, 30 minutes, or another account', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const w = world({ answers: { [`chathub_messages:${ROOM}`]: chatWire([mention('$m1')]) } })
  const v = w.make()
  await v.prepare([chat])
  assert.equal(v.verifier(chat, chat.messages[0]).verified, true)
  // Body changed in the ledger.
  assert.deepEqual(v.verifier(chat, { ...chat.messages[0], text: '差し替えた本文' }).reasons, ['original_body_changed'])
  // Another account on the case.
  assert.deepEqual(v.verifier({ ...chat, account: 'acc2' }, chat.messages[0]).reasons, ['owner_changed'])
  // Time passes beyond 30 minutes from checkedAt.
  w.clock.now = NOW + 29 * MIN
  assert.equal(v.verifier(chat, chat.messages[0]).verified, true)
  w.clock.now = NOW + 29 * MIN + 1
  assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['mcp_evidence_stale'])
  // A later prepare whose read fails replaces the earlier verified result. (CYCLE-039: a still
  // usable verified result is no longer read again, so the re-read happens once it has expired.)
  w.clock.now = NOW + 31 * MIN
  w.setFixture({ mode: 'crash', answers: {} })
  await v.prepare([chat])
  assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['mcp_server_exited'])
  assert.ok(allEnded(w.readers))
})

test('secrets: markers in command, args and env never show in results, logs, errors or a stderr pass-through', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const w = world({ answers: { [`chathub_messages:${ROOM}`]: chatWire([mention('$m1')]) } })
  const v = w.make()
  const summary = await v.prepare([chat])
  noSecrets(summary, w.logs, v.verifier(chat, chat.messages[0]), resolveChathubLaunch({ configPath: w.configPath }))
  // The stub wrote the markers to its stderr; the reader only counted it.
  const stderr = w.readers[0].stderr()
  assert.ok(stderr.bytes > 0)
  assert.deepEqual(Object.keys(stderr).sort(), ['bytes', 'chunks'])
  noSecrets(w.readers[0].stderr())
  // Errors carry codes only.
  const reader = createChathubReader({ launch: resolveChathubLaunch({ configPath: w.configPath }).launch, graceMs: 500 })
  const error = await reader.call('chathub_send_message', {}).catch((e) => e)
  noSecrets(error.message, error.stack ?? '', inspect(error))
  await reader.close()
  assert.ok(allEnded([reader, ...w.readers]))
})

// revision 1 -------------------------------------------------------------------------------------
/** A reader whose one read the test settles by hand (no process). */
function handReader() {
  let settle
  const result = new Promise((resolve, reject) => (settle = { resolve, reject }))
  return { reader: { call: () => result, close: async () => {} }, settle }
}
const launchOk = () => ({ ok: true, launch: Object.freeze({ command: 'unused', args: [], env: {} }) })

test('F1: only the latest started prepare sets the cache; while it runs the answer is unverified', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const readers = [handReader(), handReader()]
  let i = 0
  const v = createChathubIdentityVerifier({ resolveLaunch: launchOk, createReader: () => readers[i++].reader, now: () => NOW })
  // A: slow, will succeed. B: started after A, fails fast.
  const a = v.prepare([chat])
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['evidence_refreshing'])
  const b = v.prepare([chat])
  await new Promise((resolve) => setImmediate(resolve))
  readers[1].settle.reject(Object.assign(new Error('mcp_server_exited'), { code: 'mcp_server_exited' }))
  await b
  assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['mcp_server_exited'])
  readers[0].settle.resolve(chatWire([mention('$m1')]))
  await a
  // A finished last but started first: discarded; B's failure stands.
  assert.deepEqual(v.verifier(chat, chat.messages[0]), { verified: false, addressedToUser: false, reasons: ['mcp_server_exited'] })
})

test('F2: the evidence time decides the 24 hours: evidence 3 days old, ledger 10 minutes old, no notice', () => {
  const [entry] = ledger([chatMsg('$m1')])
  const old = chatWire([event('$m1', { origin_server_ts: NOW - 3 * 24 * 60 * MIN }, { 'm.mentions': { user_ids: [ME_CHAT] } })])
  const r = verifyChatEvidence(entry, entry.messages, old, NOW).get('$m1')
  assert.equal(r.evidenceAt, NOW - 3 * 24 * 60 * MIN)
  const verifier = () => ({ verified: true, addressedToUser: true, evidenceAt: r.evidenceAt, personalReplyObserved: r.personalReplyObserved, sender: r.sender })
  assert.deepEqual(receivedRequestNotices([entry], { now: NOW, hour: 13, identityVerifier: verifier }), [])
  // Same with a future evidence time; the ledger's own time alone would have passed.
  assert.deepEqual(receivedRequestNotices([entry], { now: NOW, hour: 13, identityVerifier: () => ({ ...verifier(), evidenceAt: NOW + MIN }) }), [])
  assert.equal(receivedRequestNotices([entry], { now: NOW, hour: 13, identityVerifier: () => ({ ...verifier(), evidenceAt: NOW - 10 * MIN }) }).length, 1)
  // Mail too.
  const [mail] = ledger([mailMsg('acct1~m1')])
  assert.equal(verifyMailEvidence(mail, mail.messages, mailWire([mailItem('acct1~m1', { at: NOW - 3 * 24 * 60 * MIN })]), NOW).get('acct1~m1').evidenceAt, NOW - 3 * 24 * 60 * MIN)
})

test('F3: a later reply by the owner that only the evidence shows stops the notice', () => {
  const [entry] = ledger([chatMsg('$m1')])
  const replied = chatWire([mention('$m1'), event('$r1', { sender: ME_CHAT, origin_server_ts: NOW - 5 * MIN }, { body: '対応します（架空）' })])
  const r = verifyChatEvidence(entry, entry.messages, replied, NOW).get('$m1')
  assert.equal(r.personalReplyObserved, true)
  assert.deepEqual(receivedRequestNotices([entry], { now: NOW, hour: 13, identityVerifier: () => r }), [])
  // An earlier owner message does not count.
  const before = chatWire([mention('$m1'), event('$r0', { sender: ME_CHAT, origin_server_ts: NOW - 20 * MIN }, { body: '前の発言（架空）' })])
  assert.equal(verifyChatEvidence(entry, entry.messages, before, NOW).get('$m1').personalReplyObserved, false)
  // Mail: a later message from the owner's address.
  const [mail] = ledger([mailMsg('acct1~m1')])
  const mr = verifyMailEvidence(mail, mail.messages, mailWire([mailItem('acct1~m1'), mailItem('acct1~m2', { from: ME_MAIL, to: 'taro@example.invalid', at: NOW - 5 * MIN })]), NOW).get('acct1~m1')
  assert.equal(mr.personalReplyObserved, true)
  assert.deepEqual(receivedRequestNotices([mail], { now: NOW, hour: 13, identityVerifier: () => mr }), [])
})

test('F4: the notice names the evidence sender, not the one the Bot reported', async () => {
  const chat = ledger([chatMsg('$m1', { sender: 'Botが名乗った送信者' })])[0]
  const w = world({ answers: { [`chathub_messages:${ROOM}`]: chatWire([mention('$m1')]) } })
  const v = w.make()
  await v.prepare([chat])
  const [notice] = receivedRequestNotices([chat], { now: NOW, hour: 13, identityVerifier: v.verifier })
  assert.match(notice.text, /^開発チームで@taro:example.orgから本人宛メッセージを取得しました。/)
  assert.equal(notice.text.includes('Botが名乗った送信者'), false)
  assert.ok(allEnded(w.readers))
})

// CYCLE-039: reading only what is needed --------------------------------------------------------
/** A verifier over a hand-driven fake reader that counts launches and answers from `answer()`. */
function countingVerifier(answer, options = {}) {
  const clock = { now: NOW }
  const counts = { launches: 0, calls: 0 }
  const v = createChathubIdentityVerifier({
    resolveLaunch: launchOk,
    createReader: () => {
      counts.launches += 1
      return {
        call: async (tool, args) => {
          counts.calls += 1
          return answer(args)
        },
        close: async () => {}
      }
    },
    now: () => clock.now,
    ...options
  })
  return { v, clock, counts }
}
const verifiedWire = () => chatWire([mention('$m1')])
const failing = () => {
  throw Object.assign(new Error('mcp_server_exited'), { code: 'mcp_server_exited' })
}

test('C39: nothing to read, no launch', async () => {
  const { v, counts } = countingVerifier(verifiedWire)
  await v.prepare([])
  const own = ledger([chatMsg('$o1', { fromMe: true })])[0]
  await v.prepare([own])
  assert.equal(counts.launches, 0)
})

test('C39: the same candidate on every tick is read once while its result is usable', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  const { v, clock, counts } = countingVerifier(verifiedWire)
  for (let i = 0; i < 10; i++) {
    await v.prepare([chat])
    assert.equal(v.verifier(chat, chat.messages[0]).verified, true, `tick ${i}`)
    clock.now += MIN
  }
  assert.equal(counts.launches, 1)
})

test('C39: a new candidate is read on the next tick, without waiting for the interval', async () => {
  const a = ledger([chatMsg('$m1')])[0]
  const { v, clock, counts } = countingVerifier((args) => (args.roomId === ROOM ? verifiedWire() : chatWire([mention('$n1')], { roomId: '!new:example.org' })))
  await v.prepare([a])
  clock.now += MIN
  const b = ledger([chatMsg('$n1', { key: '!new:example.org' })])[0]
  await v.prepare([a, b])
  assert.equal(counts.launches, 2)
  assert.equal(counts.calls, 2, 'only the new one was read')
  assert.equal(v.verifier(b, b.messages[0]).verified, true)
  assert.equal(v.verifier(a, a.messages[0]).verified, true)
})

test('C39: after a failure, no re-read for the backoff; then read again', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  let fail = true
  const { v, clock, counts } = countingVerifier(() => (fail ? failing() : verifiedWire()))
  await v.prepare([chat])
  assert.equal(counts.launches, 1)
  fail = false
  for (let i = 0; i < 9; i++) {
    clock.now += MIN
    await v.prepare([chat])
    // Never the old (or any) verified during the backoff.
    assert.deepEqual(v.verifier(chat, chat.messages[0]).reasons, ['mcp_server_exited'])
  }
  assert.equal(counts.launches, 1, 'no retry every minute')
  clock.now += MIN
  await v.prepare([chat])
  assert.equal(counts.launches, 2)
  assert.equal(v.verifier(chat, chat.messages[0]).verified, true)
})

test('C39: past 30 minutes the result is read again (and not before)', async () => {
  const chat = ledger([chatMsg('$m1', { at: NOW - MIN })])[0]
  const { v, clock, counts } = countingVerifier(() => chatWire([event('$m1', { origin_server_ts: NOW - MIN }, { 'm.mentions': { user_ids: [ME_CHAT] } })], { checkedAt: clock.now - MIN }))
  await v.prepare([chat])
  clock.now = NOW + 28 * MIN
  await v.prepare([chat])
  assert.equal(counts.launches, 1)
  clock.now = NOW + 30 * MIN
  // checkedAt was NOW - 1 min: now past 30 minutes.
  await v.prepare([chat])
  assert.equal(counts.launches, 2)
  assert.equal(v.verifier(chat, chat.messages[0]).verified, true)
})

test('C39: within the interval, a changed body or account never brings back the old verified', async () => {
  const chat = ledger([chatMsg('$m1')])[0]
  let fail = false
  const { v, clock, counts } = countingVerifier(() => (fail ? failing() : verifiedWire()))
  await v.prepare([chat])
  assert.equal(v.verifier(chat, chat.messages[0]).verified, true)
  // The body changes in the ledger one minute later: read at once (new), and it no longer matches.
  clock.now += MIN
  const changed = { ...chat, messages: [{ ...chat.messages[0], text: '差し替えた本文（架空）' }] }
  await v.prepare([changed])
  assert.equal(counts.launches, 2)
  assert.deepEqual(v.verifier(changed, changed.messages[0]).reasons, ['original_body_changed'])
  assert.equal(v.verifier(chat, chat.messages[0]).verified, false, 'the old body does not get it back either')
  // Another account on the case, read failing this time: still unverified, and stays so.
  fail = true
  clock.now += MIN
  const moved = { ...chat, account: 'acc2' }
  await v.prepare([moved])
  assert.equal(v.verifier(moved, moved.messages[0]).verified, false)
  clock.now += MIN
  await v.prepare([chat])
  assert.equal(v.verifier(chat, chat.messages[0]).verified, false)
})

// CYCLE-040: bounds on what chathub returns, and chathub-wide backoff ------------------------------
const FLOOD = fileURLToPath(new URL('../fixtures/dot-cases/chathub-flood-stub.mjs', import.meta.url))
const { CHATHUB_BACKOFF_MS, MAIL_MAX_BODY_BYTES, MAIL_MAX_MESSAGES, MAX_LINE_BYTES, MAX_SESSION_BYTES } = await import('../../plugins/orchimera-taskgod/worker/chathub-evidence.mjs')
const floodLaunch = (mode, size) => Object.freeze({ command: process.execPath, args: [FLOOD, mode, String(size)], env: {} })
const floodReader = (mode, size, options = {}) => createChathubReader({ launch: floodLaunch(mode, size), callTimeoutMs: 10_000, graceMs: 1_000, ...options })
const ended = (reader) => {
  const c = reader.child()
  return !c || c.exitCode !== null || c.signalCode !== null
}
const tooLarge = (e) => e.code === 'mcp_response_too_large' && !/x{20}|y{20}|z{20}/.test(String(e.message))

test('C40: the limits are the charter values', () => {
  assert.equal(MAIL_MAX_MESSAGES, 50)
  assert.equal(MAIL_MAX_BODY_BYTES, 1024 * 1024)
  assert.deepEqual(CHATHUB_BACKOFF_MS, [5 * MIN, 10 * MIN, 20 * MIN, 30 * MIN])
  assert.ok(MAX_LINE_BYTES > MAIL_MAX_BODY_BYTES && MAX_SESSION_BYTES >= MAX_LINE_BYTES)
})

test('C40 mail: 50 messages are matched, 51 are not (thread_message_count_exceeds_limit)', () => {
  const [entry] = ledger([mailMsg('acct1~m1')])
  const items = (count) => Array.from({ length: count }, (_, i) => mailItem(`acct1~m${i + 1}`))
  assert.equal(one(verifyMailEvidence(entry, entry.messages, mailWire(items(50)), NOW), 'acct1~m1').verified, true)
  assert.deepEqual(one(verifyMailEvidence(entry, entry.messages, mailWire(items(51)), NOW), 'acct1~m1'), { verified: false, addressedToUser: false, reasons: ['thread_message_count_exceeds_limit'] })
})

test('C40 mail: bodies up to 1 MiB in all are matched; one byte more is not (thread_body_exceeds_limit)', () => {
  const [entry] = ledger([mailMsg('acct1~m1')])
  const own = Buffer.byteLength(mailItem('acct1~m1').text, 'utf8')
  const wire = (extra) => mailWire([mailItem('acct1~m1'), mailItem('acct1~m2', { text: 'あ'.repeat(100) + 'x'.repeat(MAIL_MAX_BODY_BYTES - own - 300 + extra) })])
  assert.equal(one(verifyMailEvidence(entry, entry.messages, wire(0), NOW), 'acct1~m1').verified, true)
  assert.deepEqual(one(verifyMailEvidence(entry, entry.messages, wire(1), NOW), 'acct1~m1').reasons, ['thread_body_exceeds_limit'])
})

test('C40 reader: one huge response line is cut off at the line limit before any parse; the child is ended', async () => {
  const limit = 64 * 1024
  const reader = floodReader('huge', 32 * 1024 * 1024, { maxLineBytes: limit })
  const started = Date.now()
  try {
    await assert.rejects(reader.call('chathub_messages', { roomId: ROOM }), tooLarge)
  } finally {
    await reader.close()
  }
  const { bytes, aborted } = reader.received()
  assert.equal(aborted, true)
  // At most the limit plus one pipe read past it (and the initialize line), never the 32 MiB.
  assert.ok(bytes <= limit + 256 * 1024, `${bytes} bytes taken in`)
  assert.ok(ended(reader), 'child ended')
  assert.ok(Date.now() - started < 10_000)
})

test('C40 reader: a line that never ends (no newline) is cut off at the line limit; the child is ended', async () => {
  const limit = 64 * 1024
  const reader = floodReader('endless', 0, { maxLineBytes: limit, callTimeoutMs: 30_000 })
  const started = Date.now()
  try {
    await assert.rejects(reader.call('chathub_messages', { roomId: ROOM }), tooLarge)
  } finally {
    await reader.close()
  }
  assert.ok(reader.received().bytes <= limit + 256 * 1024)
  assert.ok(ended(reader), 'child ended')
  assert.ok(Date.now() - started < 10_000, 'stopped long before the call timeout')
})

test('C40 reader: a line of exactly the line limit is read; one byte more is not', async () => {
  const limit = 4096
  const ok = floodReader('exact', limit, { maxLineBytes: limit })
  try {
    assert.deepEqual(await ok.call('chathub_messages', { roomId: ROOM }), { flood: true })
  } finally {
    await ok.close()
  }
  const over = floodReader('exact', limit + 1, { maxLineBytes: limit })
  try {
    await assert.rejects(over.call('chathub_messages', { roomId: ROOM }), tooLarge)
  } finally {
    await over.close()
  }
  assert.ok(ended(ok) && ended(over))
})

test('C40 reader: the session total is bounded too: exactly the limit is taken, one byte more stops the read', async () => {
  // Many short lines (none answers the call): measure the total once, then set the limit to it.
  const size = 20_000
  const probe = floodReader('many', size, { callTimeoutMs: 700 })
  try {
    await assert.rejects(probe.call('chathub_messages', { roomId: ROOM }), (e) => e.code === 'mcp_call_timeout')
  } finally {
    await probe.close()
  }
  const total = probe.received().bytes
  assert.ok(total > size)
  const exact = floodReader('many', size, { callTimeoutMs: 700, maxSessionBytes: total })
  try {
    await assert.rejects(exact.call('chathub_messages', { roomId: ROOM }), (e) => e.code === 'mcp_call_timeout')
  } finally {
    await exact.close()
  }
  assert.deepEqual(exact.received(), { bytes: total, aborted: false })
  const over = floodReader('many', size, { callTimeoutMs: 5_000, maxSessionBytes: total - 1 })
  try {
    await assert.rejects(over.call('chathub_messages', { roomId: ROOM }), tooLarge)
  } finally {
    await over.close()
  }
  assert.equal(over.received().aborted, true)
  assert.ok([probe, exact, over].every(ended))
})

test('C40 verifier: a too large answer leaves every message unverified, starts no further read, and no child stays', async () => {
  const a = ledger([chatMsg('$a1', { at: NOW - 5 * MIN })])[0]
  const b = ledger([chatMsg('$b1', { key: '!b:example.org', at: NOW - 9 * MIN })])[0]
  const readers = []
  const logs = []
  const v = createChathubIdentityVerifier({
    resolveLaunch: () => ({ ok: true, launch: floodLaunch('huge', 16 * 1024 * 1024) }),
    createReader: (launch) => {
      const reader = createChathubReader({ launch, callTimeoutMs: 10_000, graceMs: 1_000, maxLineBytes: 64 * 1024 })
      readers.push(reader)
      return reader
    },
    now: () => NOW,
    log: (m) => logs.push(m)
  })
  assert.deepEqual(await v.prepare([a, b]), { checked: 2, verified: 0, calls: 1 })
  assert.deepEqual(v.verifier(a, a.messages[0]).reasons, ['mcp_response_too_large'])
  assert.deepEqual(v.verifier(b, b.messages[0]).reasons, ['mcp_response_too_large'])
  assert.equal(readers.length, 1)
  assert.ok(ended(readers[0]))
  assert.equal(logs.join('\n').includes('xxxx'), false, 'no body in the log')
})

test('C40 verifier: an answer already matched in the same session is dropped once a later one is too large', async () => {
  const a = ledger([chatMsg('$m1', { at: NOW - 5 * MIN })])[0]
  const b = ledger([chatMsg('$b1', { key: '!b:example.org', at: NOW - 9 * MIN })])[0]
  const { v } = countingVerifier((args) => {
    if (args.roomId === ROOM) return verifiedWire()
    throw Object.assign(new Error('mcp_response_too_large'), { code: 'mcp_response_too_large' })
  })
  await v.prepare([a, b])
  assert.deepEqual(v.verifier(a, a.messages[0]), { verified: false, addressedToUser: false, reasons: ['mcp_response_too_large'] })
  assert.deepEqual(v.verifier(b, b.messages[0]).reasons, ['mcp_response_too_large'])
})

/** A chat case of its own room, received a minute before `at`. */
const roomCase = (i) => ledger([chatMsg(`$n${i}`, { key: `!n${i}:example.org` })])[0]
const roomWire = (args) => chatWire([mention(`$n${String(args.roomId).slice(2).split(':')[0]}`)], { roomId: args.roomId })

test('C40: chathub failing all along, a new candidate every minute: launches only at 0, 5, 15, 35 and 65 minutes', async () => {
  const { v, clock, counts } = countingVerifier(failing)
  const launchedAt = []
  const cases = []
  for (let i = 0; i <= 70; i++) {
    clock.now = NOW + i * MIN
    cases.push(roomCase(i))
    const before = counts.launches
    await v.prepare(cases)
    const newest = cases.at(-1)
    if (counts.launches > before) launchedAt.push(i)
    else assert.deepEqual(v.verifier(newest, newest.messages[0]).reasons, ['chathub_backoff'], `minute ${i}`)
  }
  assert.deepEqual(launchedAt, [0, 5, 15, 35, 65])
})

test('C40: every kind of failed session counts (launch, timeout, crash, no evidence, too large); an answer that does not match does not', async () => {
  for (const code of ['mcp_launch_failed', 'mcp_call_timeout', 'mcp_server_exited', 'mcp_evidence_unavailable', 'mcp_response_too_large', 'chathub_not_configured']) {
    let resolves = 0
    const v = createChathubIdentityVerifier({
      resolveLaunch: () => (resolves += 1, code === 'chathub_not_configured' ? { ok: false, reason: code } : launchOk()),
      createReader: () => ({ call: async () => { throw Object.assign(new Error(code), { code }) }, close: async () => {} }),
      now: () => NOW + (resolves > 0 ? MIN : 0)
    })
    await v.prepare([roomCase(1)])
    assert.equal(resolves, 1, code)
    const fresh = roomCase(2)
    await v.prepare([roomCase(1), fresh])
    assert.equal(resolves, 1, `${code}: no start for a new candidate`)
    assert.deepEqual(v.verifier(fresh, fresh.messages[0]).reasons, ['chathub_backoff'], code)
  }
  // chathub answered, the evidence just did not match: no chathub-wide backoff (the message's own stays).
  const { v, clock, counts } = countingVerifier(() => ({ version: 1 }))
  await v.prepare([roomCase(1)])
  clock.now += MIN
  await v.prepare([roomCase(1), roomCase(2)])
  assert.equal(counts.launches, 2)
})

test('C40: one session with an answer resets the chathub backoff to its first step', async () => {
  let fail = true
  const { v, clock, counts } = countingVerifier((args) => (fail ? failing() : roomWire(args)))
  const at = (minute) => (clock.now = NOW + minute * MIN)
  at(0)
  await v.prepare([roomCase(0)])
  at(5)
  await v.prepare([roomCase(0), roomCase(5)])
  assert.equal(counts.launches, 2, 'blocked 5, then read at 5 (now blocked until 15)')
  at(14)
  await v.prepare([roomCase(0), roomCase(5), roomCase(14)])
  assert.equal(counts.launches, 2)
  fail = false
  at(15)
  const c15 = roomCase(15)
  await v.prepare([roomCase(0), roomCase(5), roomCase(14), c15])
  assert.equal(counts.launches, 3)
  assert.equal(v.verifier(c15, c15.messages[0]).verified, true)
  // Failing again: the backoff starts over at 5 minutes, not 30.
  fail = true
  at(16)
  await v.prepare([roomCase(16)])
  assert.equal(counts.launches, 4)
  at(20)
  await v.prepare([roomCase(16), roomCase(20)])
  assert.equal(counts.launches, 4)
  at(21)
  await v.prepare([roomCase(16), roomCase(20), roomCase(21)])
  assert.equal(counts.launches, 5)
})
