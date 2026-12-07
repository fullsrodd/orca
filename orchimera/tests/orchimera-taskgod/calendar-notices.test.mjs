// Calendar cases, their notices and the morning 「今日の予定」, then the same inside the deadline loop
// with a fake calendar reader, fake clock, storage and notifier. Ported from Orchimera's
// dot-calendar-read.test.ts (ingestDotCalendar), dot-case-reminders.test.ts (calendar rules,
// all-day wording) and the digest's 「今日の予定」. Tokyo time.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calendarReminders,
  formatEventWhen,
  ingestCalendar,
  pruneEvents,
  todaySection,
  withTodaySection
} from '../../plugins/orchimera-taskgod/worker/calendar-notices.mjs'
import { parseCalendarEvents } from '../../plugins/orchimera-taskgod/worker/calendar-read.mjs'
import { createDeadlineLoop, STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'
import { buildUnconfirmedDigest, ingestTaskGodTasks } from '../../plugins/orchimera-taskgod/worker/deadline-reminders.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
/** Monday 9 November 2026, local time. */
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms) => new Date(ms).toISOString()

/** An event case as ingestCalendar keeps it (version v1). */
function event(id, start, end, fields = {}) {
  const { state = 'event', title = id, ...rest } = fields
  return {
    id,
    key: id.replace(/^calendar:/, ''),
    title,
    version: 'v1',
    state,
    firedRules: [],
    updatedAt: 0,
    event: { calendarId: 'primary', start, end, allDay: false, status: 'confirmed', attendees: 2, updated: 'v1', ...rest }
  }
}

// Cases ---------------------------------------------------------------------------------------------
test('ingest: events become event cases, the first sync is seeded and time changes are recorded', () => {
  const NOW = Date.parse('2026-11-09T00:00:00Z')
  const [google] = parseCalendarEvents('primary', [
    {
      id: 'evt1',
      summary: '定例',
      status: 'confirmed',
      updated: '2026-11-08T00:00:00.000Z',
      start: { dateTime: '2026-11-10T10:00:00+09:00' },
      end: { dateTime: '2026-11-10T11:00:00+09:00' },
      organizer: { displayName: '上司' },
      attendees: [{ self: true, responseStatus: 'needsAction' }, { email: 'b@example.com' }]
    }
  ])
  let cases = ingestCalendar([], { source: 'ok', events: [google] }, NOW)
  assert.equal(cases[0].id, 'calendar:primary:evt1')
  assert.equal(cases[0].state, 'event')
  assert.equal(cases[0].version, google.updated)
  assert.equal(cases[0].event.seeded, true)
  const moved = { ...google, start: '2026-11-10T13:00:00+09:00', end: '2026-11-10T14:00:00+09:00', updated: 'v2' }
  cases = ingestCalendar(cases, { source: 'ok', events: [moved] }, NOW)
  assert.equal(cases[0].event.previousStart, google.start)
  assert.equal(cases[0].event.start, moved.start)
  assert.equal(cases[0].version, 'v2')
  assert.equal(cases[0].event.seeded, true)
  const fresh = { ...google, id: 'evt9', updated: 'v1' }
  cases = ingestCalendar(cases, { source: 'ok', events: [fresh] }, NOW)
  assert.equal(cases.find((item) => item.key === 'primary:evt9').event.seeded, undefined)
  // Cancelled: done, with the status it had.
  cases = ingestCalendar(cases, { source: 'ok', events: [{ ...fresh, status: 'cancelled', updated: 'v3' }] }, NOW)
  const cancelled = cases.find((item) => item.key === 'primary:evt9')
  assert.equal(cancelled.state, 'done')
  assert.equal(cancelled.event.previousStatus, 'confirmed')
  // The same version again changes nothing.
  assert.deepEqual(ingestCalendar(cases, { source: 'ok', events: [{ ...fresh, status: 'cancelled', updated: 'v3' }] }, NOW + HOUR), cases)
})

test('prune: ended events close, and two days after their end they are dropped', () => {
  const cases = [event('calendar:primary:past', iso(at(9, 9)), iso(at(9, 10))), event('calendar:primary:next', iso(at(12, 9)), iso(at(12, 10)))]
  const later = pruneEvents(cases, at(9, 11))
  assert.equal(later.find((item) => item.id === 'calendar:primary:past').state, 'done')
  assert.deepEqual(pruneEvents(cases, at(11, 10, 1)).map((item) => item.id), ['calendar:primary:next'])
})

// Notices -------------------------------------------------------------------------------------------
test('reports invitations, time changes, cancellations, clashes and meetings with open cases', () => {
  const cases = [
    event('calendar:primary:a', iso(at(9, 14)), iso(at(9, 15)), { selfResponse: 'needsAction', previousStart: iso(at(9, 13)) }),
    event('calendar:primary:b', iso(at(9, 14, 30)), iso(at(9, 15, 30))),
    event('calendar:primary:seeded', iso(at(9, 18)), iso(at(9, 19)), { selfResponse: 'needsAction', seeded: true }),
    event('calendar:primary:c', iso(at(9, 16)), iso(at(9, 17)), { status: 'cancelled', previousStatus: 'confirmed', state: 'done' })
  ]
  const related = [{ id: 'linked', state: 'needs_reply', title: '返事の件', summary: '見積の返事。ほかの話', eventCaseId: 'calendar:primary:b' }]
  const rules = (now) => calendarReminders(cases, now, 12, related).flatMap((notice) => notice.keys)
  assert.deepEqual(rules(at(9, 12)).sort(), ['case:invite', 'v1:cancelled', 'v1:changed', 'v1:double:calendar:primary:b'].sort())
  assert.ok(rules(at(9, 14, 21)).includes('v1:soon'))
  const soon = calendarReminders(cases, at(9, 14, 21), 14, related).find((notice) => notice.keys[0] === 'v1:soon')
  assert.equal(soon.title, '10分後に予定があります')
  assert.match(soon.text, /関連: 見積の返事$/)
  // Without an open related case there is no ten-minute notice.
  assert.ok(!calendarReminders(cases, at(9, 14, 21), 14, []).some((notice) => notice.keys[0] === 'v1:soon'))
  const texts = Object.fromEntries(calendarReminders(cases, at(9, 12), 12, related).map((notice) => [notice.title, notice.text]))
  assert.match(texts['予定の時間が変わりました'], /^calendar:primary:a: 11\/9 13:00 → 11\/9 14:00$/)
  assert.match(texts['予定がキャンセルされました'], /^calendar:primary:c（11\/9 16:00）$/)
  assert.match(texts['新しい招待'], /主催者不明）$/)
})

test('each key fires once; past events, declined ones and quiet hours send nothing', () => {
  let cases = [event('calendar:primary:a', iso(at(9, 14)), iso(at(9, 15)), { selfResponse: 'needsAction' })]
  const first = calendarReminders(cases, at(9, 12), 12)
  assert.deepEqual(first.map((notice) => notice.keys), [['case:invite']])
  cases = cases.map((entry) => ({ ...entry, firedRules: first.flatMap((notice) => notice.keys) }))
  assert.deepEqual(calendarReminders(cases, at(9, 12, 5), 12), [])
  // A later edit (new version) does not invite again: the invitation key is per case.
  assert.deepEqual(calendarReminders(cases.map((entry) => ({ ...entry, version: 'v2' })), at(9, 12, 6), 12), [])
  const fresh = [event('calendar:primary:x', iso(at(9, 14)), iso(at(9, 15)), { selfResponse: 'needsAction' })]
  assert.deepEqual(calendarReminders(fresh, at(9, 2), 2), [])
  assert.deepEqual(calendarReminders(fresh, at(9, 23), 23), [])
  assert.deepEqual(calendarReminders(fresh, at(9, 14, 1), 14), [])
  assert.deepEqual(calendarReminders([event('calendar:primary:d', iso(at(9, 14)), iso(at(9, 15)), { selfResponse: 'declined', previousStart: iso(at(9, 13)) })], at(9, 12), 12), [])
  assert.deepEqual(calendarReminders([event('calendar:primary:o', iso(at(9, 14)), iso(at(9, 15)), { selfResponse: 'needsAction', organizerSelf: true })], at(9, 12), 12), [])
})

test('clashes: within two days, timed meetings of two or more, counted once, the same meeting twice is not a clash', () => {
  const pair = (fields = {}, other = {}) => [
    event('calendar:primary:a', iso(at(9, 14)), iso(at(9, 15)), fields),
    event('calendar:x:b', iso(at(9, 14, 30)), iso(at(9, 15, 30)), other)
  ]
  const keys = (cases, now = at(9, 12)) => calendarReminders(cases, now, 12).flatMap((notice) => notice.keys)
  assert.deepEqual(keys(pair()), ['v1:double:calendar:x:b'])
  assert.deepEqual(keys(pair({}, { attendees: 1 })), [])
  assert.deepEqual(keys(pair({ allDay: true })), [])
  assert.deepEqual(keys(pair({}, { selfResponse: 'declined' })), [])
  assert.deepEqual(keys([event('calendar:primary:a', iso(at(9, 14)), iso(at(9, 15)), { title: '定例' }), event('calendar:x:b', iso(at(9, 14)), iso(at(9, 15)), { title: '定例' })]), [])
  assert.deepEqual(keys(pair(), at(7, 13)), [])
})

test('says 終日 for an all-day invite instead of midnight', () => {
  const invite = event('calendar:primary:days', '2026-12-04', '2026-12-07', { allDay: true, selfResponse: 'needsAction', organizer: 'masahiro.nagai@example.com' })
  const [notice] = calendarReminders([invite], at(20, 7), 12)
  assert.match(notice.text, /12\/4〜12\/6 終日/)
  assert.doesNotMatch(notice.text, /0:00/)
  assert.equal(formatEventWhen({ start: '2026-12-04', end: '2026-12-05', allDay: true }), '12/4 終日')
})

// 今日の予定 ----------------------------------------------------------------------------------------
test('the morning digest lists today’s events first, each once', () => {
  const cases = [
    event('calendar:primary:today', iso(at(9, 10)), iso(at(9, 11)), { title: '定例' }),
    event('calendar:primary:allday', '2026-11-09', '2026-11-10', { title: '出張', allDay: true }),
    event('calendar:primary:tomorrow', iso(at(10, 10)), iso(at(10, 11))),
    event('calendar:primary:declined', iso(at(9, 12)), iso(at(9, 13)), { selfResponse: 'declined' })
  ]
  const section = todaySection(cases, at(9, 8))
  assert.deepEqual(section.caseIds, ['calendar:primary:allday', 'calendar:primary:today'])
  assert.deepEqual(section.lines, ['【今日の予定】2件', '・終日 出張', '・10:00 定例'])
  assert.equal(todaySection([], at(9, 8)), null)
  const tasks = ingestTaskGodTasks([], [{ id: 't', title: 'T', status: 'doing', due: iso(at(10, 9)) }], at(9, 8))
  const digest = withTodaySection('morning', section, buildUnconfirmedDigest(tasks, 'morning'))
  assert.equal(digest.title, '朝のまとめ')
  assert.equal(
    digest.text,
    '【今日の予定】2件\n・終日 出張\n・10:00 定例\n\n【未確認】1件（同期・担当・返信状況は未確認。本人の未対応とは限りません）\n・ほか1件'
  )
  assert.deepEqual(digest.sections.map((s) => s.heading), ['今日の予定', '未確認'])
  assert.equal(withTodaySection('evening', section, null), null)
  assert.deepEqual(withTodaySection('morning', null, null), null)
})

// In the loop -----------------------------------------------------------------------------------------
const gEvent = (id, start, end, fields = {}) => ({
  id,
  calendarId: 'primary',
  title: fields.title ?? id,
  start: iso(start),
  end: iso(end),
  allDay: false,
  attendees: 2,
  status: 'confirmed',
  updated: fields.updated ?? 'u1',
  ...fields
})

function calendarWorld({ start, taskgod = false }) {
  const clock = { now: start }
  const storage = new Map()
  const sent = []
  const logs = []
  const google = { events: [], fail: null, reads: 0 }
  const calendar = {
    read: async () => {
      google.reads += 1
      return google.fail ? { source: 'unavailable', events: [], error: google.fail } : { source: 'ok', events: structuredClone(google.events) }
    }
  }
  const client = taskgod
    ? { load: async () => ({ api: 'x' }), readTasks: async (now) => ({ result: { kind: 'ok', tasks: [], at: now }, fresh: true }) }
    : { load: async () => null, readTasks: async () => assert.fail('TaskGod is not connected') }
  const loop = createDeadlineLoop({
    client,
    calendar,
    storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, structuredClone(value)) },
    notify: async (message) => void sent.push(message),
    log: (line) => logs.push(line),
    now: () => clock.now
  })
  return { clock, storage, sent, logs, google, loop }
}

test('loop: the first sync is quiet, a later invitation and time change come once each, without TaskGod', async () => {
  const w = calendarWorld({ start: at(9, 13) })
  w.google.events = [gEvent('known', at(10, 10), at(10, 11), { selfResponse: 'needsAction' })]
  await w.loop.tick()
  assert.deepEqual(w.sent, [])
  w.google.events.push(gEvent('new', at(10, 15), at(10, 16), { selfResponse: 'needsAction', organizer: '上司' }))
  w.clock.now += 5 * MIN
  await w.loop.tick()
  assert.deepEqual(w.sent, [], 'read again only after 10 minutes')
  w.clock.now = at(9, 13, 10)
  await w.loop.tick()
  assert.deepEqual(w.sent.map((m) => m.title), ['新しい招待'])
  assert.equal(w.sent[0].text, 'new（11/10 15:00、上司）')
  w.google.events[1] = { ...w.google.events[1], start: iso(at(10, 17)), end: iso(at(10, 18)), updated: 'u2' }
  for (const minutes of [20, 30]) {
    w.clock.now = at(9, 13, minutes)
    await w.loop.tick()
  }
  assert.deepEqual(w.sent.map((m) => m.title), ['新しい招待', '予定の時間が変わりました'])
  assert.equal(w.google.reads, 4)
})

test('loop: a cancellation is announced once, quiet hours wait for the morning', async () => {
  const w = calendarWorld({ start: at(9, 22) })
  w.google.events = [gEvent('meet', at(10, 15), at(10, 16))]
  await w.loop.tick()
  w.google.events = [gEvent('meet', at(10, 15), at(10, 16), { status: 'cancelled', updated: 'u2' })]
  w.clock.now = at(9, 23, 30)
  await w.loop.tick()
  assert.deepEqual(w.sent, [])
  w.clock.now = at(10, 7)
  await w.loop.tick()
  w.clock.now = at(10, 7, 10)
  await w.loop.tick()
  assert.deepEqual(w.sent.map((m) => m.title), ['予定がキャンセルされました'])
})

test('loop: the morning digest lists today’s events (TaskGod connected, no open tasks)', async () => {
  const w = calendarWorld({ start: at(9, 8), taskgod: true })
  w.google.events = [gEvent('standup', at(9, 10), at(9, 10, 30), { title: '朝会' })]
  await w.loop.tick()
  assert.deepEqual(w.sent, [{ title: '朝のまとめ', text: '【今日の予定】1件\n・10:00 朝会' }])
})

test('loop: an unreadable calendar is reported once after 30 minutes, and the OAuth token never shows', async () => {
  const w = calendarWorld({ start: at(9, 13) })
  w.google.fail = 'Calendar credentials not found: token.json in /oauth'
  for (let minute = 0; minute <= 50; minute += 1) {
    w.clock.now = at(9, 13) + minute * MIN
    await w.loop.tick()
  }
  assert.deepEqual(w.sent, [
    {
      title: 'カレンダーを読めません',
      text: 'カレンダーを30分以上読めていません（Calendar credentials not found: token.json in /oauth）。直るまでカレンダーのお知らせは届きません。'
    }
  ])
  assert.equal(w.storage.get(STATE_KEY).calendarSource.notifiedFor, at(9, 13))
})

test('loop: a restart does not announce the same invitation again', async () => {
  const w = calendarWorld({ start: at(9, 13) })
  w.google.events = [gEvent('known', at(10, 10), at(10, 11))]
  await w.loop.tick()
  w.google.events.push(gEvent('new', at(10, 15), at(10, 16), { selfResponse: 'needsAction' }))
  w.clock.now = at(9, 13, 10)
  await w.loop.tick()
  assert.equal(w.sent.length, 1)
  w.loop.stop()
  const again = createDeadlineLoop({
    client: { load: async () => null },
    calendar: { read: async () => ({ source: 'ok', events: structuredClone(w.google.events) }) },
    storage: { get: async (key) => w.storage.get(key) ?? null, set: async (key, value) => void w.storage.set(key, structuredClone(value)) },
    notify: async (message) => void w.sent.push(message),
    now: () => w.clock.now
  })
  w.clock.now = at(9, 13, 11)
  await again.tick()
  assert.equal(w.sent.length, 1)
})

test('the ten-minute notice clips each related case to 40 characters', () => {
  const cases = [event('calendar:primary:b', iso(at(9, 14, 30)), iso(at(9, 15, 30)))]
  const long = 'あ'.repeat(60)
  const related = [{ id: 'r', state: 'needs_reply', title: 't', summary: long, eventCaseId: 'calendar:primary:b' }]
  const [notice] = calendarReminders(cases, at(9, 14, 21), 14, related)
  assert.equal(notice.text.split('関連: ')[1], `${'あ'.repeat(39)}…`)
})

test('loop: without a TaskGod connection, saved TaskGod cases say nothing; the calendar still works', async () => {
  const w = calendarWorld({ start: at(9, 8) })
  // Cases left from a time TaskGod was connected, with a failing source that would be an outage.
  w.storage.set(STATE_KEY, {
    version: 1,
    cases: ingestTaskGodTasks([], [{ id: 't', title: 'T', status: 'doing', due: iso(at(9, 12)) }], at(8, 8)),
    digests: {},
    source: { failingSince: at(8, 8), error: 'TaskGod: HTTP 500' }
  })
  w.google.events = [gEvent('standup', at(9, 10), at(9, 10, 30), { title: '朝会' })]
  await w.loop.tick()
  for (let minute = 1; minute <= 40; minute += 1) {
    w.clock.now = at(9, 8) + minute * MIN
    await w.loop.tick()
  }
  assert.deepEqual(w.sent, [{ title: '朝のまとめ', text: '【今日の予定】1件\n・10:00 朝会' }])
})

test('loop: a broken OAuth file reaches the notice, the record and the logs only as a fixed message', async () => {
  const { createCalendarReader } = await import('../../plugins/orchimera-taskgod/worker/calendar-read.mjs')
  const clock = { now: at(9, 13) }
  const storage = new Map()
  const sent = []
  const logs = []
  const loop = createDeadlineLoop({
    client: { load: async () => null },
    calendar: createCalendarReader({
      oauthDir: '/fake-oauth',
      readText: (path) => (path.endsWith('token.json') ? 'ya29.secret-fragment-789' : '{}'),
      fetch: async () => assert.fail('Google is not called'),
      now: () => clock.now
    }),
    storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, structuredClone(value)) },
    notify: async (message) => void sent.push(message),
    log: (line) => logs.push(line),
    now: () => clock.now
  })
  for (let minute = 0; minute <= 40; minute += 10) {
    clock.now = at(9, 13) + minute * MIN
    await loop.tick()
  }
  assert.deepEqual(sent.map((m) => m.title), ['カレンダーを読めません'])
  assert.match(sent[0].text, /Calendar token\.json is not valid JSON/)
  const everything = JSON.stringify([sent, [...storage.entries()], logs])
  assert.ok(!everything.includes('ya29') && !everything.includes('secret-fragment'))
})
