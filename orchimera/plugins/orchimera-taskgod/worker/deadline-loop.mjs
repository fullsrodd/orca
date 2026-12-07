// The TaskGod deadline loop: once a minute it reads the owner's tasks (the client keeps reads five
// minutes apart), updates the cases, and sends the morning/evening digest and a one-time outage
// notice as host notifications. The record is saved before anything is sent, so a failed
// notification never rings again, nor does a restart. Ported from Orchimera's dot-case-tick.ts,
// TaskGod deadlines only; independent of the receiver mode.
//
// By default it behaves as Orchimera's dot did: TaskGod cases were never confirmed (owner and kind
// of deadline unknown), so no due ladder rang and the digest only counted them as 未確認. The due
// ladder and the named digest run only when the plugin storage holds `deadlineRinging: true`, the
// person's own choice; anything else (missing, unreadable, another value) keeps them off.
//
// With a calendar reader (calendar-read.mjs) the same tick also reads the owner's Google Calendars
// every 10 minutes, as the dot's signal report did, and sends the calendar notices (invitation,
// time change, cancellation, clash, ten minutes before) and the morning 「今日の予定」 by default,
// as Orchimera's dot did (calendar cases were never held back for review there).
import {
  buildDigest,
  buildUnconfirmedDigest,
  combineNotices,
  dueDigest,
  dueReminders,
  ingestTaskGodTasks,
  isSourceCurrent,
  localDate,
  markFired,
  observeSource,
  isQuietHour,
  outageNotice,
  settlePassedSteps
} from './deadline-reminders.mjs'
import { calendarReminders, ingestCalendar, pruneEvents, todaySection, withTodaySection } from './calendar-notices.mjs'
import { CASE_LEDGER_KEY } from './case-ledger.mjs'
import { receivedRequestCandidates, receivedRequestNotices, unverifiedIdentity } from './case-notices.mjs'

export const STATE_KEY = 'deadlines'
export const RINGING_KEY = 'deadlineRinging'
/** Storage switch for the mail/chat case notices: false turns them off (anything else leaves them on). */
export const CASE_NOTICES_KEY = 'caseNoticesEnabled'
export const TOGGLE_RINGING_COMMAND = 'taskgod.deadlineRinging.toggle'
export const DEADLINE_STATUS_COMMAND = 'taskgod.deadlineStatus'
const LOOK_AHEAD_MS = 14 * 24 * 3_600_000
const TICK_MS = 60_000
/** The dot's signal report read the calendar every ten minutes (dot-signals-report.ts EVERY_MS). */
export const CALENDAR_EVERY_MS = 10 * 60_000
const LOG_EVERY_MS = 10 * 60_000
/** Beyond chathub-evidence's own 60 s deadline (plus closing its child): then every message is unverified. */
const PREPARE_TIMEOUT_MS = 75_000

/** markFired on the case-notice records: one per case still in the ledger. */
function markCaseFired(caseFired, notices, cases) {
  const present = new Set(cases.map((entry) => entry.id))
  const records = caseFired.filter((entry) => present.has(entry.id))
  for (const notice of notices) {
    if (!records.some((entry) => entry.id === notice.caseId)) records.push({ id: notice.caseId, firedRules: [] })
  }
  return markFired(records, notices)
}

const emptyState = () => ({ version: 1, cases: [], digests: {}, source: {} })

function validState(value) {
  return (
    value &&
    typeof value === 'object' &&
    value.version === 1 &&
    Array.isArray(value.cases) &&
    value.cases.every((entry) => entry && typeof entry.id === 'string' && Array.isArray(entry.firedRules)) &&
    value.digests &&
    typeof value.digests === 'object' &&
    value.source &&
    typeof value.source === 'object' &&
    (value.events === undefined || (Array.isArray(value.events) && value.events.every((entry) => entry && typeof entry.id === 'string' && Array.isArray(entry.firedRules)))) &&
    (value.calendarSource === undefined || (value.calendarSource && typeof value.calendarSource === 'object')) &&
    (value.caseFired === undefined || (Array.isArray(value.caseFired) && value.caseFired.every((entry) => entry && typeof entry.id === 'string' && Array.isArray(entry.firedRules))))
  )
}

/**
 * client: { load(), readTasks(now) } (taskgod-client.mjs). storage: { get(key), set(key, value) }.
 * calendar: { read() } (calendar-read.mjs), optional.
 * testOnlyIdentityVerifier: tests only, and only as the options object's own property (an inherited
 * one, e.g. from a polluted Object.prototype, is ignored). The worker (main.mjs) never passes one.
 * identityEvidence: { prepare(cases), verifier } (chathub-evidence.mjs), own property only. main.mjs
 * passes it only when the known chathub definition resolved; each tick then awaits prepare before
 * judging received-request, and a failed or timed-out prepare leaves every message unverified.
 * Without either, the received-request notices use unverifiedIdentity and none goes out.
 * notify({ title, text }). now(), hour(at), timers and the interval are injectable for tests.
 */
export function createDeadlineLoop(options) {
  const testOnlyIdentityVerifier =
    Object.hasOwn(options, 'testOnlyIdentityVerifier') && typeof options.testOnlyIdentityVerifier === 'function'
      ? options.testOnlyIdentityVerifier
      : unverifiedIdentity
  const evidence = Object.hasOwn(options, 'identityEvidence') ? options.identityEvidence : null
  const identityEvidence =
    evidence && typeof evidence.prepare === 'function' && typeof evidence.verifier === 'function' ? evidence : null
  return createLoop(options, testOnlyIdentityVerifier, identityEvidence)
}

function createLoop({
  client,
  calendar = null,
  storage,
  notify,
  log = () => {},
  now = Date.now,
  hour = (at) => new Date(at).getHours(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  intervalMs = TICK_MS,
  prepareTimeoutMs = PREPARE_TIMEOUT_MS
}, testOnlyIdentityVerifier, identityEvidence) {
  let running = false
  let stopped = false
  let timer = null
  let lastLog = { text: '', at: -Infinity }
  let lastCalendarAt = -Infinity

  const quietLog = (text, at) => {
    // A failure every minute is logged when it changes, or every ten minutes.
    if (text !== lastLog.text || at - lastLog.at >= LOG_EVERY_MS) {
      lastLog = { text, at }
      log(text)
    }
  }

  /** The verifier for this tick: the evidence one only after its prepare finished in time. */
  async function identityFor(cases, at) {
    if (!identityEvidence) return testOnlyIdentityVerifier
    let timer
    try {
      await Promise.race([
        identityEvidence.prepare(cases),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), prepareTimeoutMs)
          timer?.unref?.()
        })
      ])
      return identityEvidence.verifier
    } catch {
      quietLog('received-request: the chathub evidence could not be read in time; every message stays unverified', at)
      return unverifiedIdentity
    } finally {
      clearTimeout(timer)
    }
  }

  async function loadState() {
    const value = await storage.get(STATE_KEY)
    if (value === null || value === undefined) {
      return emptyState()
    }
    if (!validState(value)) {
      log('deadline reminders: the saved record was not readable; starting over')
      return emptyState()
    }
    return value
  }

  async function runTick() {
    const config = await client.load().catch(() => null)
    if (!config && !calendar) {
      return 'unconfigured'
    }
    const at = now()
    const h = hour(at)
    const { result, fresh } = config ? await client.readTasks(at) : { result: null, fresh: false }
    let calendarRead = null
    if (calendar && at - lastCalendarAt >= CALENDAR_EVERY_MS) {
      lastCalendarAt = at
      calendarRead = await calendar.read().catch((error) => ({ source: 'unavailable', events: [], error: String(error?.message ?? error).slice(0, 200) }))
    }
    let state = await loadState()
    const ringing = (await storage.get(RINGING_KEY).catch(() => null)) === true
    let changed = false
    if (fresh) {
      changed = true
      state = {
        ...state,
        cases: result.kind === 'ok' ? ingestTaskGodTasks(state.cases, result.tasks, result.at) : state.cases,
        source: observeSource(state.source, result.kind === 'ok', result.at, result.kind === 'ok' ? undefined : result.error)
      }
    }
    if (calendar) {
      let events = state.events ?? []
      if (calendarRead?.source === 'unconfigured') {
        // No calendar set up here (no token.json): no outage, and any earlier one is forgotten.
        changed = true
        state = { ...state, calendarSource: { unconfigured: true } }
      } else if (calendarRead) {
        changed = true
        events = ingestCalendar(events, calendarRead, at)
        // Set up again after "not set up": start from an empty record, so a failure counts from now.
        const previous = state.calendarSource?.unconfigured === true ? {} : state.calendarSource
        state = { ...state, calendarSource: observeSource(previous, calendarRead.source === 'ok', at, calendarRead.error) }
      }
      const pruned = pruneEvents(events, at)
      if (calendarRead || JSON.stringify(pruned) !== JSON.stringify(state.events ?? [])) {
        changed = true
        state = { ...state, events: pruned }
      }
    }
    // Named deadlines only by the person's choice and from a read at most 30 minutes old; otherwise
    // the open cases are counted as 未確認, as Orchimera's dot did.
    // Without a TaskGod connection nothing of TaskGod is said (its saved cases stay as they are).
    const named = Boolean(config) && ringing && isSourceCurrent(state.source, at)
    const notices = named ? dueReminders(state.cases, at, h) : []
    // A calendar that is not set up says nothing (notices, 今日の予定, outage).
    const calendarOn = Boolean(calendar) && state.calendarSource?.unconfigured !== true
    const eventNotices = calendarOn ? calendarReminders(state.events ?? [], at, h, state.cases) : []
    const digestKind = dueDigest(state.digests, at, h)
    const taskDigest = digestKind && config ? (named ? buildDigest(state.cases, digestKind, at) : buildUnconfirmedDigest(state.cases, digestKind)) : null
    const digest = digestKind ? withTodaySection(digestKind, calendarOn ? todaySection(state.events ?? [], at) : null, taskDigest) : null
    const down = config ? outageNotice(state.source, at) : null
    const calendarDown = calendarOn ? outageNotice(state.calendarSource, at, 'カレンダー') : null
    // Mail/chat received-request notices from the case ledger (read only; the worker's case store
    // writes it). Their fired keys live here, in caseFired, so the two never write the same record.
    const caseNoticesOn = (await storage.get(CASE_NOTICES_KEY).catch(() => null)) !== false
    let messageCases = []
    if (caseNoticesOn) {
      const ledger = await storage.get(CASE_LEDGER_KEY).catch(() => null)
      messageCases = ledger && Array.isArray(ledger.cases) ? ledger.cases : []
    }
    const caseFired = state.caseFired ?? []
    const fired = new Map(caseFired.map((entry) => [entry.id, entry.firedRules]))
    // The evidence is read (prepare) and only then judged; only for messages not yet notified that
    // the ledger alone does not already stop, and in quiet hours nothing is read. With none, chathub
    // is not started (and no notice can be due).
    const candidates = isQuietHour(h) ? [] : receivedRequestCandidates(messageCases, { now: at, fired })
    const identityVerifier = candidates.length > 0 ? await identityFor(candidates, at) : testOnlyIdentityVerifier
    const caseNotices = receivedRequestNotices(messageCases, { now: at, hour: h, fired, identityVerifier })
    if (stopped) {
      return 'stopped'
    }
    if (notices.length === 0 && eventNotices.length === 0 && caseNotices.length === 0 && !digest && !down && !calendarDown) {
      if (changed) await storage.set(STATE_KEY, state)
      return 'quiet'
    }
    // Why saved before delivery: a failed notification must not fire again on the next tick.
    // A digest is recorded only when one goes out: an empty one (e.g. TaskGod not yet connected)
    // is looked at again on the next tick within its hours. (The dot recorded it either way.)
    await storage.set(STATE_KEY, {
      ...state,
      cases: markFired(state.cases, notices),
      ...(calendar ? { events: markFired(state.events ?? [], eventNotices) } : {}),
      ...(caseNotices.length ? { caseFired: markCaseFired(caseFired, caseNotices, messageCases) } : {}),
      digests: digest ? { ...state.digests, [digestKind]: localDate(at) } : state.digests,
      source: down ? { ...state.source, notifiedFor: down.since } : state.source,
      ...(calendarDown ? { calendarSource: { ...state.calendarSource, notifiedFor: calendarDown.since } } : {})
    })
    const deliveries = [
      combineNotices([...notices, ...eventNotices, ...caseNotices].map((notice) => ({ title: notice.title, text: notice.text }))),
      digest ? { title: digest.title, text: digest.text } : null,
      down?.message ?? null,
      calendarDown?.message ?? null
    ].filter(Boolean)
    for (const message of deliveries) {
      if (stopped) break
      try {
        await notify(message)
      } catch (error) {
        quietLog(`deadline reminders: notification failed: ${error?.message ?? error}`, at)
      }
    }
    return 'sent'
  }

  let current = Promise.resolve()

  /** One tick; a tick (or a toggle) still running makes this one a no-op. Never throws. */
  async function tick() {
    if (running || stopped) {
      return 'busy'
    }
    running = true
    const run = (async () => {
      try {
        return await runTick()
      } catch (error) {
        quietLog(`deadline reminders: tick failed: ${error?.message ?? error}`, now())
        return 'failed'
      } finally {
        running = false
      }
    })()
    current = run
    return run
  }

  /** Runs fn with no tick in between: waits for a running tick, holds the next ones off. */
  async function exclusive(fn) {
    while (running) {
      await current.catch(() => {})
    }
    running = true
    const run = (async () => {
      try {
        return await fn()
      } finally {
        running = false
      }
    })()
    current = run
    return run
  }

  /**
   * The person's switch: true and false in turn (missing or invalid: true next). Turning it on
   * settles every step already passed, so only steps passed afterwards ring.
   */
  function toggleRinging() {
    return exclusive(async () => {
      const before = await storage.get(RINGING_KEY).catch(() => undefined)
      const next = before !== true
      if (next) {
        const value = await storage.get(STATE_KEY)
        if (value !== null && value !== undefined && validState(value)) {
          await storage.set(STATE_KEY, { ...value, cases: settlePassedSteps(value.cases, now()) })
        }
      }
      await storage.set(RINGING_KEY, next)
      const was = before === true ? '鳴らす' : before === false ? '鳴らさない' : before === null || before === undefined ? '未設定（鳴らさない）' : '不正な値（鳴らさない）'
      return next
        ? `TaskGodの期限リマインドを「鳴らす」に切り替えました（前: ${was}）。すでに過ぎた段は鳴らさず、これから越える24時間前・2時間前・超過だけを知らせます。`
        : `TaskGodの期限リマインドを「鳴らさない」に切り替えました（前: ${was}）。朝・夕のまとめには未確認の件数だけを出します。`
    })
  }

  /** What the person can check: no token, no error text, no titles. */
  async function status() {
    const at = now()
    const ringing = (await storage.get(RINGING_KEY).catch(() => null)) === true
    const value = await storage.get(STATE_KEY).catch(() => null)
    const state = value !== null && value !== undefined && validState(value) ? value : emptyState()
    const health = (source) => ({
      lastOkAt: typeof source?.lastOkAt === 'number' ? new Date(source.lastOkAt).toISOString() : null,
      failing: source?.failingSince !== undefined
    })
    const today = localDate(at)
    return {
      ringing: ringing ? '鳴らす' : '鳴らさない',
      taskgod: health(state.source),
      // configured: false only when the calendar was found not set up (no token.json).
      calendar: { ...health(state.calendarSource), ...(state.calendarSource?.unconfigured === true ? { configured: false } : {}) },
      openTaskGodDeadlines: state.cases.filter((entry) => entry.state === 'my_commitment' && entry.due).length,
      eventsNext14Days: (state.events ?? []).filter((entry) => {
        const start = Date.parse(entry.event?.start ?? '')
        return entry.state === 'event' && start >= at && start < at + LOOK_AHEAD_MS
      }).length,
      digestsToday: { morning: state.digests.morning === today, evening: state.digests.evening === today }
    }
  }

  return {
    tick,
    toggleRinging,
    status,
    start() {
      void tick()
      timer = setIntervalFn(() => void tick(), intervalMs)
      timer?.unref?.()
      return () => this.stop()
    },
    stop() {
      stopped = true
      if (timer !== null) {
        clearIntervalFn(timer)
        timer = null
      }
    }
  }
}

/** The person's two commands; `commands` is orca.commands. */
export function registerDeadlineCommands(commands, loop) {
  commands.register(TOGGLE_RINGING_COMMAND, async () => loop.toggleRinging())
  commands.register(DEADLINE_STATUS_COMMAND, async () => JSON.stringify(await loop.status(), null, 2))
}
