// The Google Calendar reader with a fake Google (fetch) and fake OAuth files (readText): the
// owner's real calendar and OAuth folder are never touched. Ported from Orchimera's
// dot-calendar-read.test.ts.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCalendarReader, defaultCalendarOauthDir, parseCalendarEvents } from '../../plugins/orchimera-taskgod/worker/calendar-read.mjs'

const NOW = Date.parse('2026-11-09T00:00:00Z')
const googleEvent = {
  id: 'evt1',
  summary: '定例',
  status: 'confirmed',
  updated: '2026-11-08T00:00:00.000Z',
  htmlLink: 'https://www.google.com/calendar/event?eid=1',
  start: { dateTime: '2026-11-10T10:00:00+09:00' },
  end: { dateTime: '2026-11-10T11:00:00+09:00' },
  organizer: { email: 'boss@example.com', displayName: '上司' },
  attendees: [
    { email: 'me@example.com', self: true, responseStatus: 'needsAction' },
    { email: 'boss@example.com' }
  ],
  description: 'never forwarded'
}

/** Fake OAuth folder: token.json and credentials.json as text, anything else missing. */
const files = (token, credentials = { client_id: 'cid', client_secret: 'client-secret-xyz' }) => {
  const reads = []
  const readText = (path) => {
    reads.push(path)
    return path.endsWith('token.json') ? JSON.stringify(token) : path.endsWith('credentials.json') ? JSON.stringify(credentials) : null
  }
  return { readText, reads }
}

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

test('parse: keeps only event fields, with the owner’s RSVP and all-day dates', () => {
  const [timed, allDay] = parseCalendarEvents('primary', [
    googleEvent,
    { id: 'evt2', status: 'cancelled', updated: 'u', start: { date: '2026-11-11' }, end: { date: '2026-11-12' } },
    { summary: 'no id', start: { date: '2026-11-11' } }
  ])
  assert.deepEqual(timed, {
    id: 'evt1',
    calendarId: 'primary',
    title: '定例',
    start: '2026-11-10T10:00:00+09:00',
    end: '2026-11-10T11:00:00+09:00',
    allDay: false,
    attendees: 2,
    organizer: '上司',
    selfResponse: 'needsAction',
    status: 'confirmed',
    updated: '2026-11-08T00:00:00.000Z',
    htmlLink: 'https://www.google.com/calendar/event?eid=1'
  })
  assert.equal(allDay.allDay, true)
  assert.equal(allDay.start, '2026-11-11')
  assert.equal(allDay.status, 'cancelled')
  assert.equal(allDay.title, '(無題)')
  assert.throws(() => parseCalendarEvents('primary', undefined))
})

// CYCLE-026: no token.json is "not set up" (the dot called it unavailable); a missing
// credentials.json next to a token is still unavailable, as before.
test('without token.json the calendar is not set up, and Google is not called', async () => {
  const calls = []
  const reader = createCalendarReader({ oauthDir: '/nowhere', readText: () => null, fetch: async (url) => (calls.push(url), json({})), now: () => NOW })
  assert.deepEqual(await reader.read(), { source: 'unconfigured', events: [] })
  const tokenOnly = createCalendarReader({
    oauthDir: '/nowhere',
    readText: (path) => (path.endsWith('token.json') ? JSON.stringify({ access_token: 'a', created_at: NOW, expires_in: 3600 }) : null),
    fetch: async (url) => (calls.push(url), json({})),
    now: () => NOW
  })
  assert.deepEqual(await tokenOnly.read(), {
    source: 'unavailable',
    events: [],
    error: 'Calendar credentials not found: credentials.json in /nowhere (set ORCA_DOT_GOOGLE_OAUTH_DIR to move it)'
  })
  assert.deepEqual(calls, [])
})

test('an expired token is refreshed in memory, both calendars are read, and no token shows', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return url.startsWith('https://oauth2.googleapis.com/token')
      ? json({ access_token: 'fresh-access-token', expires_in: 3600 })
      : json({ items: url.includes('fullsrodd') ? [] : [googleEvent] })
  }
  const oauth = files({ access_token: 'old-access-token', refresh_token: 'refresh-token-r', created_at: 1, expires_in: 3600 })
  let clock = NOW
  const reader = createCalendarReader({ oauthDir: '/refresh-test', readText: oauth.readText, fetch, now: () => clock })
  const result = await reader.read()
  assert.equal(result.source, 'ok')
  assert.deepEqual(result.events.map((item) => item.id), ['evt1'])
  assert.match(calls[0].url, /oauth2\.googleapis\.com\/token/)
  assert.match(calls[0].init.body, /grant_type=refresh_token/)
  assert.deepEqual(
    calls.slice(1).map(({ url }) => decodeURIComponent(url.split('/calendars/')[1].split('/')[0])),
    ['primary', 'fullsrodd@gmail.com']
  )
  const query = new URL(calls[1].url).searchParams
  assert.deepEqual(
    Object.fromEntries(['singleEvents', 'showDeleted', 'maxResults', 'orderBy'].map((key) => [key, query.get(key)])),
    { singleEvents: 'true', showDeleted: 'true', maxResults: '250', orderBy: 'startTime' }
  )
  assert.equal(Date.parse(query.get('timeMax')) - Date.parse(query.get('timeMin')), 14 * 24 * 3_600_000)
  assert.equal(calls[1].init.headers.Authorization, 'Bearer fresh-access-token')
  assert.ok(!JSON.stringify(result).includes('fresh-access-token'))
  // The refreshed token is reused from memory until five minutes before it ends.
  clock = NOW + 54 * 60_000
  await reader.read()
  assert.equal(calls.filter(({ url }) => url.includes('oauth2')).length, 1)
  clock = NOW + 56 * 60_000
  await reader.read()
  assert.equal(calls.filter(({ url }) => url.includes('oauth2')).length, 2)
  // Only the two OAuth files were read; nothing was written (the reader has no way to write).
  assert.ok(oauth.reads.every((path) => /\/refresh-test\/(token|credentials)\.json$/.test(path)))
})

test('a stored token is refreshed five minutes before it ends, not later', async () => {
  const calls = []
  const fetch = async (url) => (calls.push(url), url.includes('oauth2') ? json({ access_token: 'new', expires_in: 3600 }) : json({ items: [] }))
  const token = { access_token: 'stored', refresh_token: 'r', created_at: NOW, expires_in: 3600 }
  let clock = NOW + 54 * 60_000
  const reader = createCalendarReader({ oauthDir: '/t', readText: files(token).readText, fetch, now: () => clock })
  await reader.read()
  assert.equal(calls.filter((url) => url.includes('oauth2')).length, 0)
  clock = NOW + 55 * 60_000 + 1
  await reader.read()
  assert.equal(calls.filter((url) => url.includes('oauth2')).length, 1)
})

test('one failing calendar makes the read unavailable but keeps what was read', async () => {
  const fetch = async (url) => (url.includes('fullsrodd') ? json({}, 403) : json({ items: [googleEvent] }))
  const reader = createCalendarReader({ oauthDir: '/partial', readText: files({ access_token: 'ok', created_at: NOW, expires_in: 3600 }).readText, fetch, now: () => NOW })
  const result = await reader.read()
  assert.equal(result.source, 'unavailable')
  assert.equal(result.events.length, 1)
  assert.match(result.error, /fullsrodd@gmail\.com: HTTP 403/)
})

test('a refused refresh or a network error is unavailable, and never carries a token or secret', async () => {
  const oauth = files({ access_token: 'old-access-token', refresh_token: 'refresh-token-r', created_at: 1, expires_in: 1 })
  const refused = createCalendarReader({ oauthDir: '/x', readText: oauth.readText, fetch: async () => json({ error: 'invalid_grant' }, 400), now: () => NOW })
  assert.deepEqual(await refused.read(), { source: 'unavailable', events: [], error: 'Calendar token refresh failed: invalid_grant' })
  const leaky = createCalendarReader({
    oauthDir: '/x',
    readText: oauth.readText,
    fetch: async () => {
      throw new Error('socket closed refresh_token=refresh-token-r client_secret=client-secret-xyz old-access-token')
    },
    now: () => NOW
  })
  const result = await leaky.read()
  assert.equal(result.source, 'unavailable')
  for (const secret of ['refresh-token-r', 'client-secret-xyz', 'old-access-token']) assert.ok(!result.error.includes(secret), secret)
  const broken = createCalendarReader({ oauthDir: '/x', readText: (path) => (path.endsWith('token.json') ? '{broken' : '{}'), fetch: async () => json({}), now: () => NOW })
  assert.equal((await broken.read()).source, 'unavailable')
})

test('the OAuth folder: ORCA_DOT_GOOGLE_OAUTH_DIR, else mcp-google under the home folder', () => {
  assert.equal(defaultCalendarOauthDir({ ORCA_DOT_GOOGLE_OAUTH_DIR: '/custom' }, '/home/x'), '/custom')
  assert.equal(defaultCalendarOauthDir({}, '/home/x'), '/home/x/Walkers_full/05_development/mcp-google')
})

test('a valid stored token is used without parsing credentials.json (as the dot did)', async () => {
  const calls = []
  const readText = (path) =>
    path.endsWith('token.json') ? JSON.stringify({ access_token: 'stored', created_at: NOW, expires_in: 3600 }) : path.endsWith('credentials.json') ? '{broken' : null
  const reader = createCalendarReader({ oauthDir: '/t', readText, fetch: async (url) => (calls.push(url), json({ items: [] })), now: () => NOW })
  assert.equal((await reader.read()).source, 'ok')
  assert.ok(calls.every((url) => !url.includes('oauth2')))
})

test('unreadable OAuth files give a fixed message that quotes nothing from them', async () => {
  for (const [token, credentials, name] of [
    ['ya29.secret-fragment-123', '{}', 'token.json'],
    [JSON.stringify({ access_token: 'old-access-token', refresh_token: 'refresh-token-r', created_at: 1, expires_in: 1 }), 'GOCSPX-client-secret-456', 'credentials.json']
  ]) {
    const reader = createCalendarReader({
      oauthDir: '/t',
      readText: (path) => (path.endsWith('token.json') ? token : credentials),
      fetch: async () => assert.fail('Google is not called'),
      now: () => NOW
    })
    assert.deepEqual(await reader.read(), { source: 'unavailable', events: [], error: `Calendar ${name} is not valid JSON` })
  }
})
