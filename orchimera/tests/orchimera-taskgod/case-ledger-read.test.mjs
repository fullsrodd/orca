// Reading a saved case ledger: every field is checked like the dot's zod schema (dot-case-types.ts,
// mail/chat part) plus this plugin's own message fields; a wrong type throws and nothing is
// overwritten. Unknown fields do not stop the read and are dropped from the next save (as the dot,
// which saved zod's parsed.data). Made-up messages, fake plugin storage.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CASE_LEDGER_KEY,
  createCaseLedgerStore,
  ingestCaseMessages,
  pruneCases,
  validateCaseMessage,
  validLedger
} from '../../plugins/orchimera-taskgod/worker/case-ledger.mjs'

const DAY = 24 * 3_600_000
const NOW = 100 * DAY
function fakeStorage(initial) {
  const map = new Map(initial === undefined ? [] : [[CASE_LEDGER_KEY, structuredClone(initial)]])
  let writes = 0
  return {
    map,
    writes: () => writes,
    get: async (key) => structuredClone(map.get(key) ?? null),
    set: async (key, value) => {
      writes += 1
      map.set(key, structuredClone(value))
    }
  }
}
const mail = (id, extra = {}) => ({ source: 'mail', key: 'thread-1', messageId: id, at: NOW - DAY, fromMe: false, text: '見積をご確認ください（架空）', title: '見積の件', sender: '架空商事', ...extra })

/** A full saved case with every optional field the dot's schema knows, filled with the right type. */
const fullCase = () => ({
  id: 'mail:thread-1',
  source: 'mail',
  key: 'thread-1',
  title: '見積の件',
  counterpart: '架空商事',
  account: 'me@example.invalid',
  link: 'https://example.invalid/m1',
  lastInboundAt: NOW - DAY,
  lastOutboundAt: NOW - 2 * DAY,
  lastMessageId: 'm1',
  state: 'needs_reply',
  due: '2026-11-10',
  importance: 2,
  summary: '見積の確認',
  commitment: '金曜までに返事',
  eventCaseId: 'calendar:e1',
  classifiedFor: 'm1',
  classifiedAt: NOW - DAY,
  classifierVersion: 2,
  reviewEvidence: {
    fingerprint: 'f',
    notificationScope: 'received',
    reasons: ['r'],
    checkedAt: NOW - DAY,
    fullText: true,
    historyComplete: false,
    identityVerified: false,
    upstreamLatestVerified: false,
    owner: 'user',
    evidenceMessageId: 'm1',
    dueKind: 'promise',
    due: '2026-11-10'
  },
  firedRules: ['received-request:m1'],
  updatedAt: NOW - DAY,
  messages: [
    { id: 'm0', fromMe: true, at: NOW - 2 * DAY, sender: 'me', text: '送りました' },
    { id: 'm1', fromMe: false, at: NOW - DAY, sender: '架空商事', text: '見積をご確認ください', submittedAt: NOW - DAY, addressedToUserClaim: true }
  ],
  event: { calendarId: 'c', start: 's', end: 'e', allDay: false, status: 'confirmed', attendees: 2, updated: 'u', seeded: true }
})
const ledgerOf = (...cases) => ({ version: 1, cases })

/** Sets a path like ['messages', 1, 'submittedAt'] on a fresh full case. */
function broken(path, value) {
  const entry = fullCase()
  let target = entry
  for (const key of path.slice(0, -1)) target = target[key]
  target[path.at(-1)] = value
  return ledgerOf(entry)
}

test('a full case with every field of the right type is read', async () => {
  assert.equal(validLedger(ledgerOf(fullCase())), true)
  const store = createCaseLedgerStore(fakeStorage(ledgerOf(fullCase())), () => NOW)
  assert.deepEqual((await store.read()).cases[0].id, 'mail:thread-1')
})

test('each field of the wrong type: reading throws and the stored record is not overwritten', async () => {
  const cases = [
    [['id'], 1],
    [['source'], 'calendar'],
    [['source'], 'x'],
    [['key'], null],
    [['title'], 1],
    [['counterpart'], undefined],
    [['account'], 1],
    [['account'], null],
    [['link'], false],
    [['lastInboundAt'], '1'],
    [['lastOutboundAt'], null],
    [['lastMessageId'], 1],
    [['state'], 'open'],
    [['due'], 1],
    [['importance'], '2'],
    [['summary'], null],
    [['commitment'], 1],
    [['eventCaseId'], 1],
    [['classifiedFor'], 1],
    [['classifiedAt'], '1'],
    [['classifierVersion'], '2'],
    [['reviewEvidence'], 'yes'],
    [['reviewEvidence', 'owner'], 'me'],
    [['reviewEvidence', 'fullText'], 'true'],
    [['reviewEvidence', 'notificationScope'], 'all'],
    [['reviewEvidence', 'reasons'], [1]],
    [['firedRules'], 'x'],
    [['firedRules'], [1]],
    [['updatedAt'], '2026-11-09'],
    [['updatedAt'], undefined],
    [['messages'], {}],
    [['messages', 0], null],
    [['messages', 1, 'id'], 1],
    [['messages', 1, 'fromMe'], 'false'],
    [['messages', 1, 'at'], '1'],
    [['messages', 1, 'sender'], null],
    [['messages', 1, 'text'], undefined],
    [['messages', 1, 'submittedAt'], '1'],
    [['messages', 1, 'submittedAt'], null],
    [['messages', 1, 'addressedToUserClaim'], 'true'],
    [['messages', 1, 'addressedToUserClaim'], null],
    [['event'], 1],
    [['event', 'attendees'], '2'],
    [['event', 'allDay'], 'no']
  ]
  for (const [path, value] of cases) {
    const saved = broken(path, value)
    const label = `${path.join('.')} = ${JSON.stringify(value)}`
    assert.equal(validLedger(saved), false, label)
    const storage = fakeStorage(saved)
    const store = createCaseLedgerStore(storage, () => NOW)
    await assert.rejects(store.read(), /refusing to overwrite/, label)
    await assert.rejects(store.ingest([validateCaseMessage(mail('new')).message]), /refusing to overwrite/, label)
    assert.equal(storage.writes(), 0, label)
    assert.deepEqual(storage.map.get(CASE_LEDGER_KEY), saved, label)
  }
  // The ledger itself.
  for (const saved of [[], { version: 2, cases: [] }, { version: 1 }, { version: 1, cases: [null] }, 'x']) {
    assert.equal(validLedger(saved), false, JSON.stringify(saved))
  }
})

test('updatedAt as a string is refused, so such a case can no longer escape the prune unnoticed', async () => {
  const saved = broken(['updatedAt'], String(NOW - 40 * DAY))
  saved.cases[0].state = 'done'
  const storage = fakeStorage(saved)
  await assert.rejects(createCaseLedgerStore(storage, () => NOW).ingest([validateCaseMessage(mail('x', { key: 'other' })).message]), /refusing to overwrite/)
  assert.equal(storage.writes(), 0)
})

test('older ledgers without the new fields are read (no submittedAt, no addressedToUserClaim, no optional fields)', async () => {
  const old = {
    id: 'chat:!room:example.org',
    source: 'chat',
    key: '!room:example.org',
    title: '開発チーム',
    counterpart: '山田',
    lastMessageId: 'c1',
    state: 'unclassified',
    importance: 0,
    summary: '',
    firedRules: [],
    updatedAt: NOW - DAY,
    messages: [{ id: 'c1', fromMe: false, at: NOW - DAY, sender: '山田', text: '発言' }]
  }
  // Unknown fields do not stop the read (they are dropped on the next save: see the test below).
  const saved = ledgerOf(old, { ...fullCase(), extraFromLater: { any: 1 } })
  assert.equal(validLedger(saved), true)
  const storage = fakeStorage(saved)
  const next = await createCaseLedgerStore(storage, () => NOW).ingest([validateCaseMessage(mail('m2')).message])
  assert.deepEqual(next.outcome, ['added'])
  assert.equal(validLedger(storage.map.get(CASE_LEDGER_KEY)), true)
})

test('round trip: whatever the write-side check accepts is read back', async () => {
  const variety = [
    mail('a1'),
    mail('a2', { fromMe: true, at: new Date(NOW - DAY / 2).toISOString() }),
    mail('a3', { title: undefined, sender: undefined, account: undefined, link: undefined }),
    mail('a4', { key: 'thread-2', account: 'me@example.invalid', link: 'https://example.invalid/a4', addressedToUser: true }),
    mail('a5', { key: 'thread-2', addressedToUser: false, sender: '@user:example.org' }),
    { source: 'chat', key: '!room:example.org', id: 'c1', from: '山田', fromMe: false, at: NOW - DAY, text: '別名の id・from' },
    { source: 'chat', key: '!room:example.org', messageId: 'c2', fromMe: true, at: NOW, text: 'x'.repeat(2000), title: 't'.repeat(200) },
    // Same id again with new text: the update path.
    mail('a1', { text: '本文を差し替え（架空）' })
  ]
  const storage = fakeStorage()
  const store = createCaseLedgerStore(storage, () => NOW)
  for (const [index, raw] of variety.entries()) {
    const checked = validateCaseMessage(raw)
    assert.ok(checked.message, `write side accepts #${index}`)
    await store.ingest([{ ...checked.message, submittedAt: NOW - index }])
    // Every write leaves a ledger the read side accepts.
    assert.equal(validLedger(storage.map.get(CASE_LEDGER_KEY)), true, `after #${index}`)
  }
  const read = await createCaseLedgerStore(fakeStorage(storage.map.get(CASE_LEDGER_KEY)), () => NOW).read()
  assert.equal(read.cases.flatMap((c) => c.messages).length, 7)
  // Also through the pure ingest (as the store calls it), with and without the worker's fields.
  const pure = ingestCaseMessages([], variety.map((raw) => validateCaseMessage(raw).message), NOW)
  assert.equal(validLedger(ledgerOf(...pure)), true)
})

test('with the prune: a valid ledger still prunes as before, and the pruned result reads back', async () => {
  const closed = { ...fullCase(), id: 'mail:old', key: 'old', state: 'done', updatedAt: NOW - 31 * DAY }
  const open = { ...fullCase(), id: 'mail:open', key: 'open', state: 'needs_reply', updatedAt: NOW - 31 * DAY }
  const digest = { ...fullCase(), id: 'chat:!d:x', source: 'chat', key: '!d:x', title: 'team-MENTIONS' }
  const storage = fakeStorage(ledgerOf(closed, open, digest))
  const next = await createCaseLedgerStore(storage, () => NOW).ingest([validateCaseMessage(mail('n1', { key: 'fresh' })).message])
  assert.deepEqual(next.cases.map((c) => c.id).sort(), ['mail:fresh', 'mail:open'])
  assert.deepEqual(pruneCases([closed, open, digest], NOW).map((c) => c.id), ['mail:open'])
  assert.equal(validLedger(storage.map.get(CASE_LEDGER_KEY)), true)
})

test('unknown fields: read without stopping, dropped on the next save at every level; every known field stays', async () => {
  const known = fullCase()
  const withExtras = structuredClone(known)
  withExtras.extraFromLater = { any: 1 }
  withExtras.messages[0].extraOnMessage = 'x'
  withExtras.messages[1].reactions = ['👍']
  withExtras.reviewEvidence.extraOnEvidence = true
  withExtras.event.extraOnEvent = 2
  const saved = { ...ledgerOf(withExtras), extraOnLedger: 'y' }
  const storage = fakeStorage(saved)
  const store = createCaseLedgerStore(storage, () => NOW)
  // Read: not refused, and nothing is dropped yet.
  const read = await store.read()
  assert.equal(read.cases[0].extraFromLater.any, 1)
  assert.equal(storage.writes(), 0)
  // The next save (an ingest into another case) drops them.
  await store.ingest([validateCaseMessage(mail('n1', { key: 'other' })).message])
  const after = storage.map.get(CASE_LEDGER_KEY)
  assert.deepEqual(Object.keys(after).sort(), ['cases', 'version'])
  const kept = after.cases.find((c) => c.id === known.id)
  // Every known field of the full case (all the dot's mail/chat fields and the plugin's message fields) is kept as it was.
  assert.deepEqual(kept, known)
  assert.equal(validLedger(after), true)
  // And a case the save itself changes keeps its known fields too, without the unknown ones.
  const storage2 = fakeStorage(ledgerOf(withExtras))
  await createCaseLedgerStore(storage2, () => NOW).ingest([validateCaseMessage(mail('m9', { key: 'thread-1' })).message])
  const changed = storage2.map.get(CASE_LEDGER_KEY).cases[0]
  assert.equal('extraFromLater' in changed || changed.messages.some((m) => 'extraOnMessage' in m || 'reactions' in m), false)
  assert.equal('extraOnEvidence' in changed.reviewEvidence || 'extraOnEvent' in changed.event, false)
  assert.deepEqual(changed.messages.find((m) => m.id === 'm1'), known.messages[1])
  assert.equal(changed.messages.length, 3)
})
