// Calendar events as cases and their notices: a new invitation, a time change, a cancellation,
// clashing meetings within two days and, for an event with an open related case, ten minutes
// before. Each fires once per key; quiet hours (23:00-6:59) send none. The morning digest's
// 「今日の予定」 section is built here too. Pure functions.
// Ported from Orchimera's dot: dot-case-ledger.ts (ingestDotCalendar, prune),
// dot-case-reminders.ts (eventSteps, formatDotEventWhen, dotEventTime), dot-case-digest.ts (今日の予定).
import { clipText, formatTime, isQuietHour } from './deadline-reminders.mjs'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Overlaps further out are noise until the day comes closer; the digest still lists the day. */
const CLASH_AHEAD_MS = 2 * DAY
const SOON_MS = 10 * 60_000
const KEEP_PAST_EVENT_MS = 2 * DAY
const MAX_EVENTS = 3000
/** The ten-minute notice clips each related case to 40 characters (dot-case-reminders.ts). */
const RELATED_CHARS = 40

/** All-day dates are local midnight, not UTC. */
export function eventTime(value) {
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value)
}

/** Why: an all-day invite was announced as 「12/4の0:00」; its date is the whole day, not midnight. */
export function formatEventWhen(event) {
  if (!event.allDay) {
    return formatTime(eventTime(event.start))
  }
  const date = (at) => new Date(at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })
  const start = eventTime(event.start)
  // An all-day end date is exclusive.
  const last = event.end ? eventTime(event.end) - DAY : start
  return last > start ? `${date(start)}〜${date(last)} 終日` : `${date(start)} 終日`
}

const caseIdOf = (event) => `calendar:${event.calendarId}:${event.id}`

/**
 * Events become `event` cases (cancelled: `done`). A move keeps the previous time, a status change
 * the previous status; events of a calendar seen for the first time are `seeded`, never invitations.
 */
export function ingestCalendar(cases, calendar, now) {
  const byId = new Map(cases.map((entry) => [entry.id, entry]))
  const knownCalendars = new Set(cases.flatMap((entry) => (entry.event ? [entry.event.calendarId] : [])))
  for (const event of calendar.events) {
    const id = caseIdOf(event)
    const version = event.updated || `${event.start}|${event.end}|${event.status}`
    const existing = byId.get(id)
    if (existing?.version === version) {
      continue
    }
    const before = existing?.event
    const moved = before && (before.start !== event.start || before.end !== event.end)
    const statusChanged = before && before.status !== event.status
    byId.set(id, {
      id,
      key: `${event.calendarId}:${event.id}`,
      title: event.title,
      version,
      state: event.status === 'cancelled' ? 'done' : 'event',
      firedRules: existing?.firedRules ?? [],
      updatedAt: now,
      ...(event.htmlLink ? { link: event.htmlLink } : {}),
      event: {
        calendarId: event.calendarId,
        start: event.start,
        end: event.end,
        allDay: event.allDay,
        status: event.status,
        attendees: event.attendees,
        updated: event.updated,
        ...(event.organizer ? { organizer: event.organizer } : {}),
        ...(event.organizerSelf ? { organizerSelf: true } : {}),
        ...(event.selfResponse ? { selfResponse: event.selfResponse } : {}),
        ...(event.htmlLink ? { htmlLink: event.htmlLink } : {}),
        ...(moved ? { previousStart: before.start, previousEnd: before.end } : {}),
        ...(statusChanged ? { previousStatus: before.status } : {}),
        ...(existing ? (before?.seeded ? { seeded: true } : {}) : knownCalendars.has(event.calendarId) ? {} : { seeded: true })
      }
    })
  }
  return [...byId.values()]
}

/** Ended events close; two days after their end they are dropped. */
export function pruneEvents(cases, now) {
  return cases
    .map((entry) => (entry.event && entry.state === 'event' && Date.parse(entry.event.end) < now ? { ...entry, state: 'done' } : entry))
    .filter((entry) => !(entry.event && Date.parse(entry.event.end) < now - KEEP_PAST_EVENT_MS))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_EVENTS)
}

const isOpen = (entry) => !['done', 'fyi', 'unclassified'].includes(entry.state)
const shortSummary = (text, max) => clipText((String(text).trim().split(/(?<=。)/)[0] ?? '').replace(/。$/, ''), max)

/** `stable` steps fire once per case, whatever later edits change its version. */
function eventSteps(entry, cases, related, now) {
  const event = entry.event
  if (!event) {
    return []
  }
  const start = eventTime(event.start)
  if (!(start > now)) {
    return []
  }
  const when = formatEventWhen(event)
  if (event.status === 'cancelled') {
    return event.previousStatus && event.previousStatus !== 'cancelled'
      ? [{ rule: 'cancelled', title: '予定がキャンセルされました', text: `${entry.title}（${when}）` }]
      : []
  }
  if (entry.state !== 'event' || event.selfResponse === 'declined') {
    return []
  }
  const steps = []
  if (!event.seeded && event.selfResponse === 'needsAction' && !event.organizerSelf) {
    steps.push({ rule: 'invite', stable: true, title: '新しい招待', text: `${entry.title}（${when}、${event.organizer ?? '主催者不明'}）` })
  }
  if (event.previousStart || event.previousEnd) {
    const before = event.previousStart ? formatEventWhen({ start: event.previousStart, allDay: event.allDay }) : '?'
    steps.push({ rule: 'changed', title: '予定の時間が変わりました', text: `${entry.title}: ${before} → ${when}` })
  }
  if (!event.allDay && event.attendees > 1 && start - now < CLASH_AHEAD_MS) {
    const end = eventTime(event.end)
    for (const other of cases) {
      const otherEvent = other.event
      if (!otherEvent || other.id <= entry.id || other.state !== 'event' || otherEvent.allDay || otherEvent.attendees <= 1 || otherEvent.selfResponse === 'declined') {
        continue
      }
      const otherStart = eventTime(otherEvent.start)
      // The same meeting on both calendars is one meeting, not a clash.
      const same = other.title === entry.title && otherEvent.start === event.start
      if (!same && otherStart < end && start < eventTime(otherEvent.end)) {
        steps.push({ rule: `double:${other.id}`, title: '重なっている会議', text: `${entry.title}（${when}）と ${other.title}（${formatTime(otherStart)}）` })
      }
    }
  }
  const linked = related.filter((item) => item.eventCaseId === entry.id && isOpen(item))
  if (linked.length > 0 && now >= start - SOON_MS) {
    steps.push({
      rule: 'soon',
      title: '10分後に予定があります',
      text: `${entry.title}（${when}）。関連: ${linked.map((item) => shortSummary(item.summary || item.title, RELATED_CHARS)).join(' / ')}`
    })
  }
  return steps
}

/**
 * Calendar notices due now, each key once: `case:<rule>` for stable rules, `<version>:<rule>`
 * otherwise. related: every other case, for the ten-minute notice. Quiet hours send none.
 */
export function calendarReminders(cases, now, hour, related = []) {
  if (isQuietHour(hour)) {
    return []
  }
  const notices = []
  for (const entry of cases) {
    const fired = new Set(entry.firedRules)
    for (const step of eventSteps(entry, cases, related, now)) {
      const key = step.stable ? `case:${step.rule}` : `${entry.version}:${step.rule}`
      if (!fired.has(key)) {
        notices.push({ caseId: entry.id, keys: [key], title: step.title, text: step.text })
      }
    }
  }
  return notices
}

function startOfDay(at) {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** The morning digest's 「今日の予定」, or null when today has none. */
export function todaySection(cases, now) {
  const today = startOfDay(now)
  const members = cases
    .filter(
      (entry) =>
        entry.state === 'event' &&
        entry.event &&
        entry.event.selfResponse !== 'declined' &&
        eventTime(entry.event.start) >= today &&
        eventTime(entry.event.start) < today + DAY
    )
    .sort((a, b) => eventTime(a.event.start) - eventTime(b.event.start))
  if (members.length === 0) {
    return null
  }
  const line = (entry) =>
    `・${entry.event.allDay ? '終日' : new Date(eventTime(entry.event.start)).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} ${clipText(entry.title, 40)}`
  const lines = [`【今日の予定】${members.length}件`, ...members.slice(0, 6).map(line)]
  if (members.length > 6) {
    lines.push(`・ほか${members.length - 6}件`)
  }
  return { heading: '今日の予定', caseIds: members.map((entry) => entry.id), lines }
}

/** A digest with 「今日の予定」 first (morning only), then the TaskGod part; null when both are empty. */
export function withTodaySection(kind, section, digest) {
  if (kind !== 'morning' || !section) {
    return digest
  }
  return {
    kind,
    title: '朝のまとめ',
    text: [...section.lines, ...(digest ? ['', digest.text] : [])].join('\n'),
    sections: [{ heading: section.heading, caseIds: section.caseIds }, ...(digest?.sections ?? [])]
  }
}
