// received-request notices behind the identity trust boundary. The rules are checked with a
// TEST-ONLY fake verifier that pretends identity was verified (fixtures/dot-cases/
// fake-verified-identity.mjs); the default verifier, the only one the worker uses, lets nothing
// through. Fake clock, storage and notifier; made-up messages. Tokyo time.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isDelegated1lcInquiry,
  RECEIVED_TITLE,
  receivedNotification,
  receivedRequestCandidates,
  receivedRequestNotices,
  receivedRequestReasons,
  unverifiedIdentity
} from '../../plugins/orchimera-taskgod/worker/case-notices.mjs'
import { CASE_LEDGER_KEY, ingestCaseMessages, validateCaseMessage } from '../../plugins/orchimera-taskgod/worker/case-ledger.mjs'
import { CASE_NOTICES_KEY, createDeadlineLoop, RINGING_KEY, STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'
import { FAKE_assumeVerifiedIdentity_TEST_ONLY } from '../fixtures/dot-cases/fake-verified-identity.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const NOW = at(9, 13)
const FAKE = FAKE_assumeVerifiedIdentity_TEST_ONLY({ addressedMessageIds: ['m1', 'm2', 'm3', 'c1', 'old', 'future', 'edge', '1lc'] })

const message = (id, extra = {}) => ({ source: 'mail', key: 'thread-1', messageId: id, at: NOW - 10 * MIN, fromMe: false, text: '見積をご確認ください（架空）', title: '見積の件', sender: '架空商事', ...extra })
/** Messages as the worker stores them: checked, with its own receipt time. */
function ledger(messages, submittedAt = NOW - 5 * MIN) {
  return ingestCaseMessages([], messages.map((raw) => ({ ...validateCaseMessage(raw).message, submittedAt })), submittedAt)
}
const reasons = (cases, id, now = NOW, identityVerifier = FAKE) => {
  const entry = cases.find((c) => c.messages.some((m) => m.id === id))
  return receivedRequestReasons(entry, entry.messages.find((m) => m.id === id), { now, identityVerifier })
}

test('the default verifier blocks everything, even with every claim a Bot can make', () => {
  const cases = ledger([message('m1', { addressedToUser: true, identityVerified: true, recipientId: 'owner', state: 'needs_reply' })])
  assert.equal(cases[0].messages[0].addressedToUserClaim, true)
  assert.deepEqual(reasons(cases, 'm1', NOW, unverifiedIdentity), ['authenticated_identity_unverified', 'personal_addressee_unverified'])
  assert.deepEqual(receivedRequestNotices(cases, { now: NOW, hour: 13 }), [])
  // A verifier that answers oddly or throws counts as unverified.
  assert.ok(reasons(cases, 'm1', NOW, () => ({ verified: 'yes' })).includes('authenticated_identity_unverified'))
  assert.ok(reasons(cases, 'm1', NOW, () => { throw new Error('x') }).includes('authenticated_identity_unverified'))
})

test('with the fake verifier: a fresh, addressed, unanswered message is notified once, in the old wording', () => {
  const cases = ledger([message('m1')])
  assert.deepEqual(reasons(cases, 'm1'), [])
  const notices = receivedRequestNotices(cases, { now: NOW, hour: 13, identityVerifier: FAKE })
  assert.deepEqual(notices, [
    {
      caseId: 'mail:thread-1',
      keys: ['received-request:m1'],
      title: RECEIVED_TITLE,
      text: '見積の件で架空商事から本人宛メッセージを取得しました。\n見積をご確認ください（架空）\n（取得済み本文の通知です。原サービスの最新同期・返信状況は未確認です。）'
    }
  ])
  assert.equal(notices[0].text, receivedNotification('見積の件', cases[0].messages[0]))
  // Already fired: nothing again.
  assert.deepEqual(receivedRequestNotices(cases, { now: NOW, hour: 13, identityVerifier: FAKE, fired: new Map([['mail:thread-1', ['received-request:m1']]]) }), [])
})

test('each old blocking reason', () => {
  // Not addressed to the owner (verified, but someone else's), and the owner's own message.
  const other = ledger([message('x9')])
  assert.deepEqual(reasons(other, 'x9'), ['personal_addressee_unverified'])
  const own = ledger([message('m1', { fromMe: true })])
  assert.deepEqual(reasons(own, 'm1'), ['personal_addressee_unverified', 'personal_reply_observed'])
  // No text.
  assert.deepEqual(reasons(ledger([message('m1', { text: '   ' })]), 'm1'), ['full_text_missing'])
  // Collection older than 30 minutes, in the future, or never recorded.
  assert.deepEqual(reasons(ledger([message('m1')], NOW - 30 * MIN), 'm1'), [])
  assert.deepEqual(reasons(ledger([message('m1')], NOW - 30 * MIN - 1), 'm1'), ['collection_stale'])
  assert.deepEqual(reasons(ledger([message('m1')], NOW + 1), 'm1'), ['collection_stale'])
  const unstamped = ingestCaseMessages([], [validateCaseMessage(message('m1')).message], NOW)
  assert.deepEqual(reasons(unstamped, 'm1'), ['collection_stale'])
  // 1LC delegated inquiry (the old matcher).
  const inquiry = '【資料請求】が届きました\n氏名: 架空太郎\n返信先: a@example.invalid\n対象: 物件A'
  const delegated = ledger([message('1lc', { text: inquiry, title: '【1LC】資料請求' })])
  assert.equal(isDelegated1lcInquiry(delegated[0], delegated[0].messages[0]), true)
  assert.deepEqual(reasons(delegated, '1lc'), ['delegated_1lc_inquiry'])
  assert.equal(isDelegated1lcInquiry({ source: 'mail', title: '見積' }, { fromMe: false, sender: 'x', text: inquiry }), false)
})

test('24 hours exactly passes, a moment older or in the future does not', () => {
  assert.deepEqual(reasons(ledger([message('edge', { at: NOW - 24 * HOUR })]), 'edge'), [])
  assert.deepEqual(reasons(ledger([message('old', { at: NOW - 24 * HOUR - 1 })]), 'old'), ['historical_request_current_state_unknown'])
  assert.deepEqual(reasons(ledger([message('future', { at: NOW + 1 })]), 'future'), ['historical_request_current_state_unknown'])
})

test('a later reply by the owner (even at the same time) stops it', () => {
  const answered = ledger([message('m1'), message('r1', { fromMe: true, at: NOW - 10 * MIN, text: '承知しました' })])
  assert.deepEqual(reasons(answered, 'm1'), ['personal_reply_observed'])
  const earlier = ledger([message('r0', { fromMe: true, at: NOW - 20 * MIN, text: '前の返信' }), message('m1')])
  assert.deepEqual(reasons(earlier, 'm1'), [])
})

test('quiet hours (23:00-6:59) send none; Mention digest rooms and non-mail/chat cases never', () => {
  const cases = ledger([message('m1')])
  for (const hour of [23, 0, 6]) assert.deepEqual(receivedRequestNotices(cases, { now: NOW, hour, identityVerifier: FAKE }), [], String(hour))
  assert.equal(receivedRequestNotices(cases, { now: NOW, hour: 7, identityVerifier: FAKE }).length, 1)
  const digest = [{ ...ledger([message('c1', { source: 'chat', key: '!r:x' })])[0], title: 'team-MENTIONS' }]
  assert.deepEqual(receivedRequestNotices(digest, { now: NOW, hour: 13, identityVerifier: FAKE }), [])
  assert.deepEqual(receivedRequestNotices([{ ...cases[0], source: 'task' }], { now: NOW, hour: 13, identityVerifier: FAKE }), [])
})

test('Bot claims (state, classification, addressedToUser) never decide: only the verifier does', () => {
  const claimed = ledger([message('m1', { addressedToUser: false, state: 'done', reviewEvidence: { owner: 'other' } }), message('m2', { key: 'thread-2', addressedToUser: true })])
  // With the fake verifier, m1 is notified although the Bot said "not addressed"; m2 although it said "addressed" — the claim is ignored either way.
  assert.deepEqual(receivedRequestNotices(claimed, { now: NOW, hour: 13, identityVerifier: FAKE }).map((n) => n.keys[0]).sort(), ['received-request:m1', 'received-request:m2'])
  assert.deepEqual(receivedRequestNotices(claimed, { now: NOW, hour: 13 }), [])
})

// In the loop ------------------------------------------------------------------------------------
function loopWorld({ messages = [message('m1')], verifier, extra = {}, storageExtra = [] } = {}) {
  const storage = new Map([[CASE_LEDGER_KEY, { version: 1, cases: ledger(messages) }], ...storageExtra])
  const sent = []
  const clock = { now: NOW }
  const io = {
    get: async (key) => structuredClone(storage.get(key) ?? null),
    set: async (key, value) => void storage.set(key, structuredClone(value))
  }
  const loop = createDeadlineLoop({
    client: { load: async () => null },
    calendar: { read: async () => ({ source: 'unconfigured', events: [] }) },
    storage: io,
    notify: async (m) => void sent.push(m),
    now: () => clock.now,
    ...(verifier ? { testOnlyIdentityVerifier: verifier } : {}),
    ...extra
  })
  return { storage, sent, clock, loop, io }
}

// CYCLE-038: the worker now passes the chathub evidence when the known definition resolves; this is
// the loop without it (no definition, or not resolved), which stays at no notice.
test('loop without chathub evidence (no definition): no received-request notice, whatever the ledger or env says', async () => {
  process.env.ORCHIMERA_IDENTITY_VERIFIER = 'fake'
  process.env.ORCHIMERA_ASSUME_VERIFIED = '1'
  try {
    const w = loopWorld({ messages: [message('m1', { addressedToUser: true, identityVerified: true })], storageExtra: [['identityVerifier', 'fake'], [CASE_NOTICES_KEY, true]] })
    await w.loop.tick()
    w.clock.now += MIN
    await w.loop.tick()
    assert.deepEqual(w.sent, [])
  } finally {
    delete process.env.ORCHIMERA_IDENTITY_VERIFIER
    delete process.env.ORCHIMERA_ASSUME_VERIFIED
  }
})

test('loop: a polluted Object.prototype cannot swap the verifier in (own property only)', async () => {
  Object.prototype.testOnlyIdentityVerifier = FAKE
  try {
    const w = loopWorld()
    await w.loop.tick()
    assert.deepEqual(w.sent, [])
  } finally {
    delete Object.prototype.testOnlyIdentityVerifier
  }
  assert.equal('testOnlyIdentityVerifier' in {}, false)
  // The same world with the verifier as an own property does notify (so the 0 above is the guard).
  const own = loopWorld({ verifier: FAKE })
  await own.loop.tick()
  assert.equal(own.sent.length, 1)
})

test('loop with the fake verifier: one notice, recorded before sending, never twice; the switch turns it off', async () => {
  const w = loopWorld({ verifier: FAKE })
  await w.loop.tick()
  assert.deepEqual(w.sent.map((m) => m.title), [RECEIVED_TITLE])
  assert.deepEqual(w.storage.get(STATE_KEY).caseFired, [{ id: 'mail:thread-1', firedRules: ['received-request:m1'] }])
  // The ledger itself is not written by the loop.
  assert.equal(w.storage.get(CASE_LEDGER_KEY).cases[0].firedRules.length, 0)
  w.clock.now += MIN
  await w.loop.tick()
  assert.equal(w.sent.length, 1)
  const off = loopWorld({ verifier: FAKE, storageExtra: [[CASE_NOTICES_KEY, false]] })
  await off.loop.tick()
  assert.deepEqual(off.sent, [])
})

test('loop: if the record cannot be saved, nothing is sent (and the next tick may try again)', async () => {
  const w = loopWorld({ verifier: FAKE })
  let failSaves = true
  const loop = createDeadlineLoop({
    client: { load: async () => null },
    calendar: { read: async () => ({ source: 'unconfigured', events: [] }) },
    storage: { get: w.io.get, set: async (key, value) => { if (failSaves) throw new Error('disk full'); return w.io.set(key, value) } },
    notify: async (m) => void w.sent.push(m),
    now: () => w.clock.now,
    testOnlyIdentityVerifier: FAKE
  })
  assert.equal(await loop.tick(), 'failed')
  assert.deepEqual(w.sent, [])
  failSaves = false
  w.clock.now += MIN
  await loop.tick()
  assert.equal(w.sent.length, 1)
})

test('loop: received-request and deadline notices go out together in one notification', async () => {
  const due = NOW + 20 * HOUR
  const taskgod = {
    load: async () => ({ api: 'x' }),
    readTasks: async (now) => ({ result: { kind: 'ok', tasks: [{ id: 't1', title: '架空の締切', status: 'doing', due: new Date(due).toISOString() }], at: now }, fresh: true })
  }
  const w = loopWorld({ verifier: FAKE, storageExtra: [[RINGING_KEY, true]], extra: { client: taskgod } })
  await w.loop.tick()
  assert.equal(w.sent.length, 1)
  assert.equal(w.sent[0].title, 'お知らせ2件')
  assert.match(w.sent[0].text, /【明日までの期限】\n・架空の締切（/)
  assert.match(w.sent[0].text, /【本人宛メッセージ（取得済み）】\n・見積の件で架空商事から本人宛メッセージを取得しました。/)
  // The deadline default (no ringing) is unchanged when the switch is absent.
  const quiet = loopWorld({ verifier: FAKE, extra: { client: taskgod } })
  await quiet.loop.tick()
  assert.deepEqual(quiet.sent.map((m) => m.title), [RECEIVED_TITLE])
})

// CYCLE-039: only what the evidence could still decide is worth reading ---------------------------
test('candidates: not yet notified, and not already stopped by the ledger alone', () => {
  const cases = ledger([
    message('m1'),
    message('m2', { key: 'thread-2', at: NOW - 24 * HOUR - 1 }),
    message('m3', { key: 'thread-3', text: '   ' }),
    message('r1', { key: 'thread-4', fromMe: true }),
    message('m4', { key: 'thread-5' }),
    message('r2', { key: 'thread-5', fromMe: true, at: NOW - 5 * MIN, text: '返信' }),
    message('c1', { source: 'chat', key: '!r:x' })
  ])
  const picked = receivedRequestCandidates(cases, { now: NOW, fired: new Map([['chat:!r:x', ['received-request:c1']]]) })
  assert.deepEqual(picked.flatMap((c) => c.messages.map((m) => m.id)), ['m1'])
  // Collection older than 30 minutes, or quietly nothing at all.
  assert.deepEqual(receivedRequestCandidates(ledger([message('m1')], NOW - 31 * MIN), { now: NOW }), [])
  assert.deepEqual(receivedRequestCandidates([], { now: NOW }), [])
  // A candidate case keeps its own fields (key, account) for the read.
  assert.equal(picked[0].key, 'thread-1')
})
