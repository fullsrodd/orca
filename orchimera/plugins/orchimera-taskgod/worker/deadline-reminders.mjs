// TaskGod deadlines as code: the owner's accepted tasks with a due date become cases, each rings its
// due ladder (24 h, 2 h, overdue) once, quiet hours hold it, and the morning and evening digests
// list each case once. Pure functions; time, storage and delivery live in deadline-loop.mjs.
// Ported from Orchimera's dot (src/main/dot): dot-taskgod.ts (parse), dot-taskgod-cases.ts (cases),
// dot-case-reminders.ts (ladder, quiet hours, fired keys), dot-case-digest.ts (digests),
// dot-case-tick.ts (combining, outage). Only the TaskGod part: no calendar, mail or chat cases.

const HOUR = 3_600_000
const DAY = 24 * HOUR
const KEEP_FIRED = 40
const PER_SECTION = 6
const NOTICE_LINES = 8
export const OUTAGE_MS = 30 * 60_000
/** How old the last good read may be before its deadlines are no longer announced. */
export const SOURCE_FRESH_MS = 30 * 60_000

/** `proposed` is TaskGod's unaccepted AI suggestion, so it is not the owner's work yet. */
const OPEN_STATUSES = new Set(['accepted', 'planned', 'doing', 'blocked', 'on_hold'])
const DUE_RULES = ['due-24h', 'due-2h', 'overdue']

const isString = (value) => typeof value === 'string'
const isNullishString = (value) => value === undefined || value === null || typeof value === 'string'

/** Open tasks only; extra fields are fine, one bad row is skipped, a non-list is an error. */
export function parseTaskGodTasks(body) {
  if (!Array.isArray(body)) {
    throw new Error('TaskGodの応答がタスク一覧ではありません')
  }
  return body.flatMap((row) => {
    if (
      !row ||
      typeof row !== 'object' ||
      !isString(row.id) ||
      !isString(row.title) ||
      !isString(row.status) ||
      !['due_at', 'project_name', 'updated_at', 'deleted_at'].every((field) => isNullishString(row[field]))
    ) {
      return []
    }
    if (row.deleted_at || !OPEN_STATUSES.has(row.status)) {
      return []
    }
    const due = row.due_at ? Date.parse(row.due_at) : Number.NaN
    const updated = row.updated_at ? Date.parse(row.updated_at) : Number.NaN
    return [
      {
        id: row.id,
        title: row.title.trim() || '(無題)',
        status: row.status,
        ...(Number.isNaN(due) ? {} : { due: new Date(due).toISOString() }),
        ...(row.project_name ? { project: row.project_name } : {}),
        ...(Number.isNaN(updated) ? {} : { updatedAt: updated })
      }
    ]
  })
}

const keyOf = (task) => `taskgod:${task.id}`
export const caseIdOf = (task) => `task:${keyOf(task)}`
/** Why the due date alone: a status edit must not ring the same deadline again. */
const versionOf = (task) => `due:${task.due}`
const commitmentOf = (task) => `${task.title}（TaskGod${task.project ? `・${task.project}` : ''}）`

/** Due tasks become `my_commitment` cases; tasks gone from the list (or undated) close. */
export function ingestTaskGodTasks(cases, tasks, now) {
  const due = new Map(tasks.flatMap((task) => (task.due ? [[caseIdOf(task), task]] : [])))
  const byId = new Map(
    cases.map((entry) => [entry.id, due.has(entry.id) || entry.state === 'done' ? entry : { ...entry, state: 'done', updatedAt: now }])
  )
  for (const [id, task] of due) {
    const existing = byId.get(id)
    const version = versionOf(task)
    if (existing?.version === version && existing.state === 'my_commitment' && existing.title === task.title) {
      continue
    }
    // Why seeded: a task long overdue when first seen is backlog for the digest, not news.
    const seeded = !existing && Date.parse(task.due) < now - DAY ? DUE_RULES.map((rule) => `${version}:${rule}`) : []
    byId.set(id, {
      id,
      key: keyOf(task),
      title: task.title,
      version,
      state: 'my_commitment',
      due: task.due,
      status: task.status,
      commitment: commitmentOf(task),
      firedRules: [...(existing?.firedRules ?? []), ...seeded],
      updatedAt: now
    })
  }
  return [...byId.values()]
}

/** The source's health after a read: a good read clears the failure (and its notice). */
export function observeSource(source, ok, now, error) {
  const current = source ?? {}
  return ok ? { lastOkAt: now } : { ...current, failingSince: current.failingSince ?? now, ...(error ? { error } : {}) }
}

/** Whether the last good read is recent enough to announce its deadlines. */
export function isSourceCurrent(source, now) {
  const at = source?.lastOkAt
  return at !== undefined && at <= now && now - at <= SOURCE_FRESH_MS && (source.failingSince === undefined || source.failingSince < at)
}

export function isQuietHour(hour) {
  return hour >= 23 || hour < 7
}

export function formatTime(at) {
  return new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function clipText(text, max) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  if (flat.length <= max) {
    return flat
  }
  const head = flat.slice(0, max - 1)
  const comma = Math.max(head.lastIndexOf('、'), head.lastIndexOf('，'))
  return `${comma > max / 2 ? head.slice(0, comma) : head}…`
}

export function dueWhat(entry) {
  return clipText((entry.commitment || entry.title).replace(/（TaskGod[^）]*）$/, ''), 50)
}

function ladder(entry, now) {
  const due = entry.due ? Date.parse(entry.due) : Number.NaN
  if (entry.state !== 'my_commitment' || Number.isNaN(due)) {
    return []
  }
  const text = `${dueWhat(entry)}（${formatTime(due)}）`
  return [
    { rule: 'due-24h', at: due - 24 * HOUR, title: '明日までの期限', text },
    { rule: 'due-2h', at: due - 2 * HOUR, title: 'あと2時間の期限', text },
    { rule: 'overdue', at: due, title: '期限を過ぎたもの', text }
  ].filter((step) => now >= step.at)
}

/**
 * Notices due now, never one already fired: only the latest step that came due speaks, and every
 * step passed is settled with it. Quiet hours hold them all (no deadline is an alert).
 */
export function dueReminders(cases, now, hour) {
  if (isQuietHour(hour)) {
    return []
  }
  const notices = []
  for (const entry of cases) {
    const steps = ladder(entry, now)
    const last = steps.at(-1)
    const key = (step) => `${entry.version}:${step.rule}`
    if (!last || entry.firedRules.includes(key(last))) {
      continue
    }
    notices.push({ caseId: entry.id, keys: steps.map(key), title: last.title, text: last.text })
  }
  return notices
}

/**
 * When the person turns the ladder on: every step already passed counts as fired, so the days the
 * ladder was off do not ring at once; only steps passed after this ring.
 */
export function settlePassedSteps(cases, now) {
  return cases.map((entry) => {
    const keys = ladder(entry, now).map((step) => `${entry.version}:${step.rule}`)
    return keys.length ? { ...entry, firedRules: [...new Set([...entry.firedRules, ...keys])].slice(-KEEP_FIRED) } : entry
  })
}

export function markFired(cases, notices) {
  const byCase = new Map()
  for (const notice of notices) {
    byCase.set(notice.caseId, [...(byCase.get(notice.caseId) ?? []), ...notice.keys])
  }
  return cases.map((entry) => {
    const keys = byCase.get(entry.id)
    return keys ? { ...entry, firedRules: [...new Set([...entry.firedRules, ...keys])].slice(-KEEP_FIRED) } : entry
  })
}

export function localDate(at) {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function startOfDay(at) {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** A digest that missed its hours (the computer was off) is skipped, not sent late. */
export function dueDigest(digests, now, hour) {
  const today = localDate(now)
  if (hour >= 8 && hour < 12 && digests?.morning !== today) {
    return 'morning'
  }
  if (hour >= 18 && hour < 23 && digests?.evening !== today) {
    return 'evening'
  }
  return null
}

const dueTime = (entry) => (entry.due ? Date.parse(entry.due) : Number.NaN)
const dueLine = (entry) => `・${dueWhat(entry)}（${entry.due ? formatTime(Date.parse(entry.due)) : '期限不明'}）`

function sectionsFor(kind, now) {
  const today = startOfDay(now)
  const open = (entry) => entry.state === 'my_commitment'
  if (kind === 'morning') {
    return [{ heading: '期限（過ぎたもの・今日・明日）', match: (entry) => open(entry) && dueTime(entry) < today + 2 * DAY }]
  }
  return [
    { heading: '保存期限が過去（実施状況は別途確認）', match: (entry) => open(entry) && dueTime(entry) < now },
    { heading: '今後48時間の約束', match: (entry) => open(entry) && dueTime(entry) >= now && dueTime(entry) <= now + 2 * DAY }
  ]
}

/** Each case under at most one heading, six lines each, the rest counted; nothing to say: null. */
export function buildDigest(cases, kind, now) {
  const used = new Set()
  const sections = []
  const lines = []
  for (const section of sectionsFor(kind, now)) {
    const members = cases.filter((entry) => !used.has(entry.id) && section.match(entry)).sort((a, b) => dueTime(a) - dueTime(b))
    if (members.length === 0) {
      continue
    }
    for (const entry of members) used.add(entry.id)
    sections.push({ heading: section.heading, caseIds: members.map((entry) => entry.id) })
    lines.push(...(lines.length ? [''] : []), `【${section.heading}】${members.length}件`, ...members.slice(0, PER_SECTION).map(dueLine))
    if (members.length > PER_SECTION) {
      lines.push(`・ほか${members.length - PER_SECTION}件`)
    }
  }
  if (sections.length === 0) {
    return null
  }
  return { kind, title: kind === 'morning' ? '朝のまとめ' : '夕方のまとめ', text: lines.join('\n'), sections }
}

/**
 * The digest as Orchimera's dot sent it for TaskGod: its review layer could not confirm who owns a
 * task or what kind of deadline it is, so each open TaskGod case became an unnamed "未確認" entry
 * (dot-case-review.ts dotReviewView, dot-case-digest.ts). Only the count is shown; none: null.
 */
export function buildUnconfirmedDigest(cases, kind) {
  const unknown = cases.filter((entry) => entry.state === 'my_commitment')
  if (unknown.length === 0) {
    return null
  }
  return {
    kind,
    title: kind === 'morning' ? '朝のまとめ' : '夕方のまとめ',
    text: [`【未確認】${unknown.length}件（同期・担当・返信状況は未確認。本人の未対応とは限りません）`, `・ほか${unknown.length}件`].join('\n'),
    sections: [{ heading: '未確認', caseIds: unknown.map((entry) => entry.id) }]
  }
}

/** Several notices become one message: each heading once, at most eight lines, the rest counted. */
export function combineNotices(messages) {
  if (messages.length <= 1) {
    return messages[0] ?? null
  }
  const groups = new Map()
  for (const message of messages) {
    groups.set(message.title, [...(groups.get(message.title) ?? []), message.text])
  }
  const lines = []
  let shown = 0
  for (const [heading, texts] of groups) {
    const room = NOTICE_LINES - shown
    if (room <= 0) {
      break
    }
    lines.push(`${lines.length ? '\n' : ''}【${heading}】`, ...texts.slice(0, room).map((text) => `・${text}`))
    shown += Math.min(room, texts.length)
  }
  if (messages.length > shown) {
    lines.push('', `ほか${messages.length - shown}件は朝・夕のまとめに入れます。`)
  }
  const [first] = groups.keys()
  return { title: groups.size === 1 ? `${first}（${messages.length}件）` : `お知らせ${messages.length}件`, text: lines.join('\n') }
}

/** The one notice for a source (TaskGod, カレンダー) that has failed for 30 minutes, or null. */
export function outageNotice(source, now, name = 'TaskGod') {
  const since = source?.failingSince
  if (since === undefined || source.notifiedFor === since || now - since < OUTAGE_MS || (source.lastOkAt ?? 0) > now - OUTAGE_MS) {
    return null
  }
  return {
    since,
    message: {
      title: `${name}を読めません`,
      text: `${name}を30分以上読めていません${source.error ? `（${source.error}）` : ''}。直るまで${name}のお知らせは届きません。`
    }
  }
}
