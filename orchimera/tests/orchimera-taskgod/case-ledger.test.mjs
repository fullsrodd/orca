// The mail and chat case ledger (ingest and storage only), with made-up messages and a fake plugin
// storage; no Chathub, mail or chat data. Ported from Orchimera's dot-case-ledger.test.ts (the
// mail/chat ingest parts) and the rules of dot-case-ledger.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CASE_LEDGER_KEY,
  createCaseLedgerStore,
  ingestCaseMessages,
  isCaseDirty,
  MESSAGES_PER_CASE,
  pruneCases
} from '../../plugins/orchimera-taskgod/worker/case-ledger.mjs'
import { createDeadlineLoop, STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'

const DAY = 24 * 3_600_000
const message = (id, at, fromMe, text = 'ご確認お願いします', extra = {}) => ({
  source: 'mail',
  key: 'thread-1',
  messageId: id,
  title: '見積の件',
  sender: fromMe ? 'me@example.com' : '取引先 <client@example.com>',
  fromMe,
  at,
  text,
  account: 'me@example.com',
  ...extra
})
const chat = (id, at, extra = {}) => ({ source: 'chat', key: '!room:example.org', messageId: id, title: '開発チーム', sender: '山田', fromMe: false, at, text: `発言${id}`, ...extra })

function fakeStorage(initial = []) {
  const map = new Map(initial)
  return { map, get: async (key) => structuredClone(map.get(key) ?? null), set: async (key, value) => void map.set(key, structuredClone(value)) }
}

/** What the classifier would leave behind (classification itself is not part of this Cycle). */
const classified = (cases, state) => cases.map((entry) => ({ ...entry, state, importance: 8, classifierVersion: 2, classifiedFor: entry.lastMessageId }))

test('a thread becomes an unclassified case; the person’s reply keeps its state but makes it dirty again', () => {
  const [created] = ingestCaseMessages([], [message('m1', 1000, false)], 10_000)
  assert.deepEqual(
    {
      id: created.id,
      state: created.state,
      lastInboundAt: created.lastInboundAt,
      lastMessageId: created.lastMessageId,
      counterpart: created.counterpart,
      account: created.account,
      title: created.title
    },
    { id: 'mail:thread-1', state: 'unclassified', lastInboundAt: 1000, lastMessageId: 'm1', counterpart: '取引先 <client@example.com>', account: 'me@example.com', title: '見積の件' }
  )
  assert.equal(isCaseDirty(created), true)
  assert.equal('reviewEvidence' in created, false)
  const judged = classified([created], 'needs_reply')
  assert.equal(isCaseDirty(judged[0]), false)
  const [replied] = ingestCaseMessages(judged, [message('m2', 2000, true, '承知しました')], 20_000)
  assert.equal(replied.state, 'needs_reply')
  assert.equal(replied.lastOutboundAt, 2000)
  assert.equal(replied.lastMessageId, 'm2')
  assert.equal(replied.counterpart, '取引先 <client@example.com>')
  assert.equal(isCaseDirty(replied), true)
  // The person's own message is kept with fromMe.
  assert.deepEqual(replied.messages.map((m) => [m.id, m.fromMe]), [['m1', false], ['m2', true]])
})

test('a classified case becomes dirty again when a new message arrives, and repeated reports are deduplicated', () => {
  let cases = classified(ingestCaseMessages([], [message('m1', 1000, false)], 5000), 'fyi')
  const again = ingestCaseMessages(cases, [message('m1', 1000, false)], 6000)
  assert.deepEqual(again, cases)
  assert.equal(isCaseDirty(again[0]), false)
  cases = ingestCaseMessages(again, [message('m3', 3000, false)], 7000)
  assert.deepEqual(cases[0].messages.map((item) => item.id), ['m1', 'm3'])
  assert.equal(isCaseDirty(cases[0]), true)
  // The same message with the full text it lacked before updates it and makes the case dirty.
  const fuller = ingestCaseMessages(classified(cases, 'fyi'), [message('m3', 3000, false, '全文の本文')], 8000)
  assert.equal(fuller[0].messages.at(-1).text, '全文の本文')
  assert.equal(isCaseDirty(fuller[0]), true)
})

test('at most 30 messages per case, oldest dropped, in time order', () => {
  const batch = Array.from({ length: 35 }, (_, i) => message(`m${i}`, 1000 + (34 - i) * 10, false))
  const [entry] = ingestCaseMessages([], batch, 9000)
  assert.equal(entry.messages.length, MESSAGES_PER_CASE)
  assert.deepEqual(entry.messages.map((m) => m.at), Array.from({ length: 30 }, (_, i) => 1050 + i * 10))
  assert.equal(entry.lastMessageId, 'm0')
})

test('chat: Mention digest rooms are skipped; names win over raw ids; Chathub stand-ins are replaced', () => {
  assert.deepEqual(ingestCaseMessages([], [chat('c1', 100, { title: 'walkers-MENTIONS' })], 1000), [])
  let cases = ingestCaseMessages([], [chat('c1', 100, { title: '!room:example.org' })], 1000)
  assert.equal(cases[0].title, '!room:example.org')
  cases = ingestCaseMessages(cases, [chat('c2', 200, { sender: '@googlechat_1:walkers.internal' })], 2000)
  // A resolved room name replaces the raw id; a raw sender id does not replace a named one.
  assert.equal(cases[0].title, '開発チーム')
  assert.equal(cases[0].counterpart, '山田')
  const pending = [{ ...cases[0], messages: [...cases[0].messages, { id: 'chathub-pending:x', fromMe: false, at: 300, sender: '', text: '' }] }]
  const real = ingestCaseMessages(pending, [chat('c3', 300)], 3000)
  assert.deepEqual(real[0].messages.map((m) => m.id), ['c1', 'c2', 'c3'])
  // Mail is never treated as a digest room.
  assert.equal(ingestCaseMessages([], [message('m1', 1, false, 'x', { title: 'x-MENTIONS' })], 1).length, 1)
})

test('only mail and chat messages with a key, an id and a time are taken; aliases id/from are read', () => {
  const cases = ingestCaseMessages(
    [],
    [
      { source: 'calendar', key: 'k', messageId: 'x', at: 1 },
      { source: 'mail', key: '', messageId: 'x', at: 1 },
      { source: 'mail', key: 'k', at: 1 },
      { source: 'mail', key: 'k', messageId: 'x', at: Number.NaN },
      { source: 'mail', key: 'k', id: 'x', from: '差出人', fromMe: false, at: 5, text: 't', title: '件名' }
    ],
    10
  )
  assert.deepEqual(cases.map((c) => [c.id, c.counterpart, c.lastMessageId]), [['mail:k', '差出人', 'x']])
})

test('prune: closed cases go after 30 days, digest rooms go, and the newest 3000 stay', () => {
  const now = 100 * DAY
  const base = { key: 'k', title: 't', counterpart: '', lastMessageId: 'm', importance: 0, summary: '', firedRules: [], messages: [] }
  const cases = [
    { ...base, id: 'mail:old-done', source: 'mail', state: 'done', updatedAt: now - 31 * DAY },
    { ...base, id: 'mail:old-fyi', source: 'mail', state: 'fyi', updatedAt: now - 31 * DAY },
    { ...base, id: 'mail:recent-done', source: 'mail', state: 'done', updatedAt: now - 29 * DAY },
    { ...base, id: 'mail:old-open', source: 'mail', state: 'needs_reply', updatedAt: now - 300 * DAY },
    { ...base, id: 'chat:digest', source: 'chat', state: 'unclassified', title: 'x-MENTIONS', updatedAt: now }
  ]
  assert.deepEqual(pruneCases(cases, now).map((c) => c.id), ['mail:recent-done', 'mail:old-open'])
  const many = Array.from({ length: 3005 }, (_, i) => ({ ...base, id: `mail:${i}`, source: 'mail', state: 'unclassified', updatedAt: i }))
  const kept = pruneCases(many, now)
  assert.equal(kept.length, 3000)
  assert.equal(kept[0].id, 'mail:3004')
  assert.equal(kept.at(-1).id, 'mail:5')
})

test('storage: its own key, untouched by and not touching the deadline record', async () => {
  const deadlines = { version: 1, cases: [], digests: { morning: '2026-11-09' }, source: { lastOkAt: 1 } }
  const storage = fakeStorage([[STATE_KEY, deadlines]])
  let clock = 1000
  const store = createCaseLedgerStore(storage, () => clock)
  await store.ingest([message('m1', 900, false)])
  assert.deepEqual(storage.map.get(STATE_KEY), deadlines)
  assert.equal(storage.map.get(CASE_LEDGER_KEY).cases[0].id, 'mail:thread-1')
  // The deadline loop writes its own key and leaves the ledger as it is.
  const loop = createDeadlineLoop({
    client: { load: async () => ({ api: 'x' }), readTasks: async (now) => ({ result: { kind: 'ok', tasks: [], at: now }, fresh: true }) },
    storage,
    notify: async () => {},
    now: () => clock
  })
  const before = storage.map.get(CASE_LEDGER_KEY)
  clock = new Date(2026, 10, 9, 13).getTime()
  await loop.tick()
  assert.deepEqual(storage.map.get(CASE_LEDGER_KEY), before)
  assert.notDeepEqual(storage.map.get(STATE_KEY), deadlines)
  // Reading back and ingesting more keeps one case.
  clock += 1000
  await store.ingest([message('m2', 950, true, '返信')])
  const { cases } = await store.read()
  assert.equal(cases.length, 1)
  assert.deepEqual(cases[0].messages.map((m) => m.id), ['m1', 'm2'])
})

test('storage: an invalid ledger is not overwritten; an empty store starts empty', async () => {
  assert.deepEqual(await createCaseLedgerStore(fakeStorage()).read(), { version: 1, cases: [] })
  const broken = fakeStorage([[CASE_LEDGER_KEY, { version: 9, cases: 'x' }]])
  const store = createCaseLedgerStore(broken)
  await assert.rejects(store.ingest([message('m1', 1, false)]), /refusing to overwrite/)
  assert.deepEqual(broken.map.get(CASE_LEDGER_KEY), { version: 9, cases: 'x' })
})
