// Reads the owner's Google Calendars with the OAuth files the mcp-google server already uses
// (credentials.json, token.json). Only event fields leave this module; access tokens stay in this
// reader's memory, the shared token.json is never rewritten, and no token reaches an error text.
// Ported from Orchimera's dot (src/main/dot/dot-calendar-read.ts).
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const CALENDAR_IDS = ['primary', 'fullsrodd@gmail.com']
const LOOK_AHEAD_MS = 14 * 24 * 3_600_000
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars'
/** mcp-google refreshes five minutes early; so do we. */
const REFRESH_EARLY_MS = 5 * 60_000
const TIMEOUT_MS = 20_000
const LIMITS = { short: 200, link: 500, calendarEvents: 400 }

const record = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
const str = (value) => (typeof value === 'string' ? value : '')
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export function defaultCalendarOauthDir(env = process.env, home = homedir()) {
  return env.ORCA_DOT_GOOGLE_OAUTH_DIR || join(home, 'Walkers_full', '05_development', 'mcp-google')
}

/** A fixed message on failure: a parser's error can quote the file, and these files hold secrets. */
function parseFile(text, name) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Calendar ${name} is not valid JSON`)
  }
}

/** The file's text; null when it does not exist; an error (naming only the file) when unreadable. */
function readTextFile(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error(`Calendar ${path.split(/[\\/]/).pop()} could not be read (${error?.code ?? 'error'})`)
  }
}

/** Google's event resource, reduced to the fields the cases keep. */
export function parseCalendarEvents(calendarId, items) {
  if (!Array.isArray(items)) {
    throw new Error('Calendar response without items')
  }
  return items.map(record).flatMap((item) => {
    const start = record(item.start)
    const end = record(item.end)
    const id = str(item.id)
    const startAt = str(start.dateTime) || str(start.date)
    if (!id || !startAt) {
      return []
    }
    const attendees = Array.isArray(item.attendees) ? item.attendees.map(record) : []
    const self = attendees.find((attendee) => attendee.self === true)
    const organizer = record(item.organizer)
    const organizerName = str(organizer.displayName) || str(organizer.email)
    return [
      {
        id: id.slice(0, 1024),
        calendarId,
        title: (str(item.summary) || '(無題)').slice(0, LIMITS.short),
        start: startAt,
        end: str(end.dateTime) || str(end.date) || startAt,
        allDay: !str(start.dateTime),
        attendees: attendees.length,
        ...(organizerName ? { organizer: organizerName.slice(0, LIMITS.short) } : {}),
        ...(organizer.self === true ? { organizerSelf: true } : {}),
        ...(self && str(self.responseStatus) ? { selfResponse: str(self.responseStatus).slice(0, 32) } : {}),
        status: (str(item.status) || 'confirmed').slice(0, 32),
        updated: str(item.updated).slice(0, 64),
        ...(str(item.htmlLink) ? { htmlLink: str(item.htmlLink).slice(0, LIMITS.link) } : {})
      }
    ]
  })
}

/**
 * A reader of the next 14 days of every calendar, cancellations included so changes can be
 * noticed: { source: 'ok', events } | { source: 'unavailable', events, error } |
 * { source: 'unconfigured', events: [] } when there is no token.json (no calendar set up here:
 * Google is not called and nothing is reported; the dot reported this as an outage).
 * options (tests): oauthDir, calendarIds, fetch, now, readText.
 */
export function createCalendarReader(options = {}) {
  const io = {
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    now: options.now ?? Date.now,
    readText: options.readText ?? readTextFile
  }
  const dir = options.oauthDir ?? defaultCalendarOauthDir()
  /** Refreshed access tokens, in memory only. */
  let refreshed = null
  const secrets = new Set()
  const clean = (text) => {
    let value = String(text ?? '')
    for (const secret of secrets) if (secret) value = value.split(secret).join('***')
    return value.slice(0, LIMITS.short)
  }

  async function accessToken(tokenText) {
    const credentialText = io.readText(join(dir, 'credentials.json'))
    if (tokenText === null || credentialText === null) {
      // Why name the files and folder: on a new computer they are simply absent until copied there.
      const missing = [tokenText === null && 'token.json', credentialText === null && 'credentials.json'].filter(Boolean).join(', ')
      throw new Error(`Calendar credentials not found: ${missing} in ${dir} (set ORCA_DOT_GOOGLE_OAUTH_DIR to move it)`)
    }
    const token = record(parseFile(tokenText, 'token.json'))
    for (const secret of [str(token.access_token), str(token.refresh_token)]) secrets.add(secret)
    const now = io.now()
    const expiresAt = num(token.created_at) + num(token.expires_in) * 1000
    if (str(token.access_token) && num(token.created_at) && now < expiresAt - REFRESH_EARLY_MS) {
      return str(token.access_token)
    }
    if (refreshed && now < refreshed.expiresAt - REFRESH_EARLY_MS) {
      return refreshed.token
    }
    // credentials.json is read only to refresh, as the dot did.
    const credentials = record(parseFile(credentialText, 'credentials.json'))
    const client = record(credentials.installed ?? credentials.web ?? credentials)
    secrets.add(str(client.client_secret))
    const response = await io.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: str(token.refresh_token),
        client_id: str(client.client_id),
        client_secret: str(client.client_secret)
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    const body = record(await response.json().catch(() => ({})))
    if (!response.ok || !str(body.access_token)) {
      throw new Error(`Calendar token refresh failed: ${str(body.error) || response.status}`)
    }
    secrets.add(str(body.access_token))
    refreshed = { token: str(body.access_token), expiresAt: now + num(body.expires_in) * 1000 }
    return refreshed.token
  }

  async function read() {
    let tokenText
    try {
      tokenText = io.readText(join(dir, 'token.json'))
    } catch (error) {
      return { source: 'unavailable', events: [], error: clean(error instanceof Error ? error.message : error) }
    }
    if (tokenText === null) {
      return { source: 'unconfigured', events: [] }
    }
    let token
    try {
      token = await accessToken(tokenText)
    } catch (error) {
      return { source: 'unavailable', events: [], error: clean(error instanceof Error ? error.message : error) }
    }
    const now = io.now()
    const events = []
    const failed = []
    for (const calendarId of options.calendarIds ?? CALENDAR_IDS) {
      const query = new URLSearchParams({
        timeMin: new Date(now).toISOString(),
        timeMax: new Date(now + LOOK_AHEAD_MS).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        showDeleted: 'true',
        maxResults: '250'
      })
      try {
        const response = await io.fetch(`${EVENTS_URL}/${encodeURIComponent(calendarId)}/events?${query}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(TIMEOUT_MS)
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        events.push(...parseCalendarEvents(calendarId, record(await response.json()).items))
      } catch (error) {
        failed.push(`${calendarId}: ${clean(error instanceof Error ? error.message : error)}`)
      }
    }
    const kept = events.slice(0, LIMITS.calendarEvents)
    return failed.length > 0 ? { source: 'unavailable', events: kept, error: clean(failed.join('; ')) } : { source: 'ok', events: kept }
  }

  return { read }
}
