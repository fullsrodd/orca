// A calendar that is not set up (no token.json in the OAuth folder) says nothing: Google is not
// called, no outage is recorded or announced, no calendar notice or 今日の予定 goes out. A token
// that is there but unusable is still an outage, announced once after 30 minutes. Fake OAuth
// files (readText), fake Google (fetch), fake clock, storage and notifier; Tokyo time.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCalendarReader } from '../../plugins/orchimera-taskgod/worker/calendar-read.mjs'
import { createDeadlineLoop, STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'

const MIN = 60_000
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms) => new Date(ms).toISOString()
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function world(start) {
  const clock = { now: start }
  const files = new Map() // name -> text, or an Error to throw
  const google = { calls: 0, status: 200, items: [] }
  const reader = createCalendarReader({
    oauthDir: '/fake-oauth',
    calendarIds: ['primary'],
    readText: (path) => {
      const value = files.get(path.split('/').pop())
      if (value instanceof Error) throw value
      return value ?? null
    },
    fetch: async () => {
      google.calls += 1
      return google.status === 200 ? json({ items: google.items }) : json({}, google.status)
    },
    now: () => clock.now
  })
  const storage = new Map()
  const sent = []
  const loop = createDeadlineLoop({
    client: { load: async () => null },
    calendar: reader,
    storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, structuredClone(value)) },
    notify: async (message) => void sent.push(message),
    now: () => clock.now
  })
  const setUp = () => {
    files.set('token.json', JSON.stringify({ access_token: 'access-123456', created_at: clock.now, expires_in: 3600 * 24 }))
    files.set('credentials.json', JSON.stringify({ client_id: 'cid', client_secret: 'secret-123456' }))
  }
  const run = async (from, minutes) => {
    for (let minute = 0; minute <= minutes; minute += 1) {
      clock.now = from + minute * MIN
      await loop.tick()
    }
  }
  return { clock, files, google, storage, sent, loop, setUp, run }
}

const gItem = (id, start, fields = {}) => ({
  id,
  summary: fields.summary ?? id,
  status: 'confirmed',
  updated: fields.updated ?? 'u1',
  start: { dateTime: iso(start) },
  end: { dateTime: iso(start + 60 * MIN) },
  attendees: [{ self: true, responseStatus: fields.response ?? 'accepted' }, { email: 'b@example.com' }]
})

test('not set up: 40 minutes of ticks, including the morning, send nothing and never call Google', async () => {
  const w = world(at(9, 7, 50))
  await w.run(at(9, 7, 50), 40)
  assert.deepEqual(w.sent, [])
  assert.equal(w.google.calls, 0)
  assert.deepEqual(w.storage.get(STATE_KEY).calendarSource, { unconfigured: true })
  const status = await w.loop.status()
  assert.deepEqual(status.calendar, { lastOkAt: null, failing: false, configured: false })
})

test('a token that is there but Google fails is reported once after 30 minutes', async () => {
  const w = world(at(9, 13))
  w.setUp()
  w.google.status = 500
  await w.run(at(9, 13), 45)
  assert.deepEqual(w.sent.map((m) => m.title), ['カレンダーを読めません'])
  assert.match(w.sent[0].text, /primary: HTTP 500/)
  assert.ok(!JSON.stringify([w.sent, [...w.storage]]).includes('access-123456'))
})

test('a token.json that cannot be read is an outage, named without its content', async () => {
  const w = world(at(9, 13))
  w.files.set('token.json', Object.assign(new Error('EACCES: permission denied, open /fake-oauth/token.json'), { code: 'EACCES' }))
  w.files.set('credentials.json', '{}')
  // The real reader's own file errors name only the file; a fake readText error is passed through cleaned.
  await w.run(at(9, 13), 31)
  assert.deepEqual(w.sent.map((m) => m.title), ['カレンダーを読めません'])
  assert.equal(w.google.calls, 0)
})

test('set up later: from the next read the calendar works (first sync quiet, then a new invitation)', async () => {
  const w = world(at(9, 13))
  await w.run(at(9, 13), 15)
  assert.deepEqual(w.sent, [])
  w.setUp()
  w.google.items = [gItem('known', at(10, 10), { response: 'needsAction' })]
  await w.run(at(9, 13, 20), 10)
  assert.deepEqual(w.sent, [])
  assert.equal((await w.loop.status()).calendar.configured, undefined)
  // Read every 10 minutes: at 13:20 and 13:30.
  assert.equal((await w.loop.status()).calendar.lastOkAt, iso(at(9, 13, 30)))
  assert.equal(w.google.calls, 2)
  w.google.items.push(gItem('new', at(10, 15), { response: 'needsAction' }))
  await w.run(at(9, 13, 31), 10)
  assert.deepEqual(w.sent.map((m) => m.title), ['新しい招待'])
})

test('no longer set up: the outage is forgotten, nothing is announced, and 今日の予定 stops', async () => {
  const w = world(at(9, 13))
  w.setUp()
  w.google.status = 500
  await w.run(at(9, 13), 20)
  assert.ok(w.storage.get(STATE_KEY).calendarSource.failingSince !== undefined)
  // The files are removed before the 30 minutes are up.
  w.files.clear()
  await w.run(at(9, 13, 21), 60)
  assert.deepEqual(w.sent, [])
  assert.deepEqual(w.storage.get(STATE_KEY).calendarSource, { unconfigured: true })
  assert.deepEqual((await w.loop.status()).calendar, { lastOkAt: null, failing: false, configured: false })
  // Events read while it was set up do not come back as 今日の予定 the next morning.
  const v = world(at(9, 13))
  v.setUp()
  v.google.items = [gItem('standup', at(10, 10))]
  await v.run(at(9, 13), 0)
  v.files.clear()
  await v.run(at(10, 7, 55), 20)
  assert.deepEqual(v.sent, [])
})

test('the real file reader: a missing token.json is not set up, an unreadable one is an outage naming only the file', async () => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'oauth-'))
  try {
    const fetch = async () => assert.fail('Google is not called')
    assert.deepEqual(await createCalendarReader({ oauthDir: dir, fetch }).read(), { source: 'unconfigured', events: [] })
    writeFileSync(join(dir, 'token.json'), 'ya29.secret-in-file')
    chmodSync(join(dir, 'token.json'), 0o000)
    const result = await createCalendarReader({ oauthDir: dir, fetch }).read()
    assert.equal(result.source, 'unavailable')
    assert.match(result.error, /^Calendar token\.json could not be read \(E[A-Z]+\)$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// CYCLE-026 revision 1: once set up, a failure is an outage again, counted from the new token.
test('not set up, then OAuth files that keep failing (HTTP 500): one notice 30 minutes later', async () => {
  const w = world(at(9, 13))
  await w.run(at(9, 13), 15)
  w.setUp()
  w.google.status = 500
  await w.run(at(9, 13, 16), 80)
  assert.deepEqual(w.sent.map((m) => m.title), ['カレンダーを読めません'])
  // The first read with the files was at 13:20; the notice came 30 minutes after it.
  const source = w.storage.get(STATE_KEY).calendarSource
  assert.equal(source.unconfigured, undefined)
  assert.equal(source.failingSince, at(9, 13, 20))
  assert.equal(source.notifiedFor, at(9, 13, 20))
  const status = await w.loop.status()
  assert.deepEqual(status.calendar, { lastOkAt: null, failing: true })
})

test('not set up, then a broken token.json: one notice 30 minutes later', async () => {
  const w = world(at(9, 13))
  await w.run(at(9, 13), 15)
  w.files.set('token.json', '{broken')
  w.files.set('credentials.json', '{}')
  await w.run(at(9, 13, 16), 60)
  assert.deepEqual(w.sent.map((m) => m.title), ['カレンダーを読めません'])
  assert.match(w.sent[0].text, /Calendar token\.json is not valid JSON/)
  const status = await w.loop.status()
  assert.equal(status.calendar.failing, true)
  assert.equal(status.calendar.configured, undefined)
})
