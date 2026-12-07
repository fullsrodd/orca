// TaskGod deadlines as code (pure functions), ported from Orchimera's dot tests:
// dot-taskgod.test.ts (parse, cases), dot-case-reminders.test.ts (ladder, quiet hours, digests),
// dot-case-tick.ts (combining, outage). Local time is pinned to Asia/Tokyo.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDigest,
  buildUnconfirmedDigest,
  combineNotices,
  dueDigest,
  dueReminders,
  ingestTaskGodTasks,
  isQuietHour,
  isSourceCurrent,
  markFired,
  observeSource,
  outageNotice,
  parseTaskGodTasks
} from '../../plugins/orchimera-taskgod/worker/deadline-reminders.mjs'

const NOW = Date.parse('2026-11-07T01:00:00Z') // 10:00 in Tokyo
const HOUR = 3_600_000
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const task = (id, dueInHours, extra = {}, now = NOW) => ({
  id,
  title: `Task ${id}`,
  status: 'planned',
  due: new Date(now + dueInHours * HOUR).toISOString(),
  ...extra
})

test('parse: keeps open tasks with their due date and project, and skips the rest', () => {
  const tasks = parseTaskGodTasks([
    { id: 'a', title: 'Invoice', status: 'doing', due_at: '2026-11-08T00:00:00.000Z', project_name: 'Acme', extra: 1 },
    { id: 'b', title: 'Done', status: 'done', due_at: null },
    { id: 'c', title: 'Suggestion', status: 'proposed' },
    { id: 'd', title: 'Deleted', status: 'planned', deleted_at: '2026-11-01T00:00:00Z' },
    { id: 'e', title: 'Undated', status: 'blocked', due_at: null, project_name: null },
    { title: 'no id', status: 'doing' },
    { id: 'f', title: 'Bad due', status: 'doing', due_at: 5 },
    { id: 'g', title: '  ', status: 'on_hold', updated_at: '2026-11-06T00:00:00Z' }
  ])
  assert.deepEqual(tasks, [
    { id: 'a', title: 'Invoice', status: 'doing', due: '2026-11-08T00:00:00.000Z', project: 'Acme' },
    { id: 'e', title: 'Undated', status: 'blocked' },
    { id: 'g', title: '(無題)', status: 'on_hold', updatedAt: Date.parse('2026-11-06T00:00:00Z') }
  ])
})

test('parse: refuses a body that is not a task list', () => {
  assert.throws(() => parseTaskGodTasks({ error: 'Authentication required' }), /タスク一覧ではありません/)
})

test('cases: ring the due ladder once per due date and close tasks that are no longer open', () => {
  let cases = ingestTaskGodTasks([], [task('soon', 1.5), task('later', 20), task('none', 0, { due: undefined })], NOW)
  assert.deepEqual(
    cases.map((entry) => [entry.id, entry.state]),
    [
      ['task:taskgod:soon', 'my_commitment'],
      ['task:taskgod:later', 'my_commitment']
    ]
  )
  const first = dueReminders(cases, NOW, 10)
  assert.deepEqual(
    first.map((notice) => [notice.caseId, notice.title]),
    [
      ['task:taskgod:soon', 'あと2時間の期限'],
      ['task:taskgod:later', '明日までの期限']
    ]
  )
  assert.match(first[0].text, /^Task soon（/)
  cases = markFired(cases, first)
  // A status change keeps the due date, so nothing rings again.
  cases = ingestTaskGodTasks(cases, [task('soon', 1.5, { status: 'doing' }), task('later', 20)], NOW)
  assert.deepEqual(dueReminders(cases, NOW, 10), [])
  // Overdue rings once more; a finished task leaves the list and closes.
  const overdue = dueReminders(ingestTaskGodTasks(cases, [task('soon', 1.5)], NOW + 2 * HOUR), NOW + 2 * HOUR, 10)
  assert.deepEqual(overdue.map((notice) => notice.title), ['期限を過ぎたもの'])
  const closed = ingestTaskGodTasks(cases, [task('soon', 1.5)], NOW)
  assert.equal(closed.find((entry) => entry.id === 'task:taskgod:later').state, 'done')
  assert.deepEqual(dueReminders(closed.filter((entry) => entry.id === 'task:taskgod:later'), NOW + 30 * HOUR, 10), [])
})

test('cases: a new due date is a new ladder; the project shows only in the record', () => {
  let cases = ingestTaskGodTasks([], [task('a', 20, { project: 'Acme' })], NOW)
  assert.equal(cases[0].version, `due:${task('a', 20).due}`)
  assert.equal(cases[0].commitment, 'Task a（TaskGod・Acme）')
  cases = markFired(cases, dueReminders(cases, NOW, 10))
  assert.deepEqual(dueReminders(cases, NOW, 10), [])
  cases = ingestTaskGodTasks(cases, [task('a', 10, { project: 'Acme' })], NOW)
  const again = dueReminders(cases, NOW, 10)
  assert.deepEqual(again.map((notice) => notice.title), ['明日までの期限'])
  assert.match(again[0].text, /^Task a（\d/)
})

test('cases: long-overdue tasks seen first are kept for the digest instead of ringing', () => {
  const cases = ingestTaskGodTasks([], [task('old', -24 * 30)], NOW)
  assert.deepEqual(dueReminders(cases, NOW, 10), [])
  assert.match(buildDigest(cases, 'morning', NOW).text, /Task old（/)
  // Overdue by less than a day when first seen: it still rings once.
  assert.deepEqual(dueReminders(ingestTaskGodTasks([], [task('fresh', -3)], NOW), NOW, 10).map((n) => n.title), ['期限を過ぎたもの'])
})

test('ladder: only the latest step that came due is sent, and every passed step is settled', () => {
  const due = at(10, 12)
  const cases = ingestTaskGodTasks([], [{ id: 'p', title: '資料を送る', status: 'doing', due: new Date(due).toISOString() }], due - 30 * HOUR)
  assert.deepEqual(dueReminders(cases, due - 30 * HOUR, 9), [])
  const late = dueReminders(cases, due - HOUR, 11)
  assert.equal(late.length, 1)
  assert.deepEqual(late[0].keys, [`due:${new Date(due).toISOString()}:due-24h`, `due:${new Date(due).toISOString()}:due-2h`])
  assert.equal(late[0].title, 'あと2時間の期限')
  const after = markFired(cases, late)
  assert.deepEqual(dueReminders(after, due - HOUR / 2, 11), [])
})

test('quiet hours (23:00-6:59) hold deadline notices until 7:00', () => {
  assert.deepEqual([22, 23, 0, 6, 7].map(isQuietHour), [false, true, true, true, false])
  const cases = ingestTaskGodTasks([], [task('a', 20)], NOW)
  assert.deepEqual(dueReminders(cases, NOW, 2), [])
  assert.deepEqual(dueReminders(cases, NOW, 23), [])
  assert.equal(dueReminders(cases, NOW, 7).length, 1)
})

test('the fired record keeps the latest 40 keys', () => {
  const [entry] = ingestTaskGodTasks([], [task('a', 20)], NOW)
  const old = { ...entry, firedRules: Array.from({ length: 45 }, (_, i) => `old:${i}`) }
  const [marked] = markFired([old], dueReminders([old], NOW, 10))
  assert.equal(marked.firedRules.length, 40)
  assert.equal(marked.firedRules.at(-1), `${entry.version}:due-24h`)
})

test('digests: each case under exactly one heading', () => {
  const now = at(9, 8)
  const iso = (ms) => new Date(ms).toISOString()
  const cases = ingestTaskGodTasks(
    [],
    [
      { id: 'due', title: '見積を送る', status: 'doing', due: iso(at(10, 9)) },
      { id: 'later', title: '先の話', status: 'planned', due: iso(at(20, 9)) },
      { id: 'past', title: '過ぎた件', status: 'planned', due: iso(at(9, 6)) }
    ],
    now
  )
  const morning = buildDigest(cases, 'morning', now)
  assert.deepEqual(
    morning.sections.map((section) => [section.heading, section.caseIds]),
    [['期限（過ぎたもの・今日・明日）', ['task:taskgod:past', 'task:taskgod:due']]]
  )
  assert.equal(morning.title, '朝のまとめ')
  assert.match(morning.text, /^【期限（過ぎたもの・今日・明日）】2件\n・過ぎた件（/)
  const evening = buildDigest(cases, 'evening', at(9, 18))
  assert.deepEqual(
    evening.sections.map((section) => [section.heading, section.caseIds]),
    [
      ['保存期限が過去（実施状況は別途確認）', ['task:taskgod:past']],
      ['今後48時間の約束', ['task:taskgod:due']]
    ]
  )
  const ids = evening.sections.flatMap((section) => section.caseIds)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(buildDigest(cases.map((entry) => ({ ...entry, state: 'done' })), 'morning', now), null)
  assert.equal(buildDigest([], 'evening', now), null)
})

test('digests: six lines per heading, the rest counted', () => {
  const now = at(9, 8)
  const cases = ingestTaskGodTasks(
    [],
    Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, title: `件${i}`, status: 'doing', due: new Date(at(9, 12) + i * 60_000).toISOString() })),
    now
  )
  const lines = buildDigest(cases, 'morning', now).text.split('\n')
  assert.equal(lines[0], '【期限（過ぎたもの・今日・明日）】9件')
  assert.equal(lines.length, 1 + 6 + 1)
  assert.equal(lines.at(-1), '・ほか3件')
})

test('digests: each once a day within its hours; a missed one is skipped', () => {
  assert.equal(dueDigest({}, at(9, 8), 8), 'morning')
  assert.equal(dueDigest({ morning: '2026-11-09' }, at(9, 9), 9), null)
  assert.equal(dueDigest({}, at(9, 13), 13), null)
  assert.equal(dueDigest({ morning: '2026-11-09' }, at(9, 18), 18), 'evening')
  assert.equal(dueDigest({ evening: '2026-11-09' }, at(9, 23), 23), null)
  assert.equal(dueDigest({ morning: '2026-11-08' }, at(9, 11, 59), 11), 'morning')
  assert.equal(dueDigest({}, at(9, 23), 23), null)
})

test('combining: several notices become one message of at most eight lines', () => {
  const one = { title: '明日までの期限', text: 'A' }
  assert.equal(combineNotices([]), null)
  assert.deepEqual(combineNotices([one]), one)
  const same = combineNotices([one, { title: '明日までの期限', text: 'B' }])
  assert.deepEqual(same, { title: '明日までの期限（2件）', text: '【明日までの期限】\n・A\n・B' })
  const many = combineNotices([
    ...Array.from({ length: 6 }, (_, i) => ({ title: '明日までの期限', text: `d${i}` })),
    ...Array.from({ length: 4 }, (_, i) => ({ title: '期限を過ぎたもの', text: `o${i}` }))
  ])
  assert.equal(many.title, 'お知らせ10件')
  assert.equal(many.text.split('\n').filter((line) => line.startsWith('・')).length, 8)
  assert.match(many.text, /ほか2件は朝・夕のまとめに入れます。$/)
})

test('source health: failures keep their start, a good read clears them', () => {
  let source = observeSource({}, false, NOW, 'TaskGod: HTTP 500')
  source = observeSource(source, false, NOW + HOUR, 'TaskGod: HTTP 502')
  assert.deepEqual(source, { failingSince: NOW, error: 'TaskGod: HTTP 502' })
  assert.deepEqual(observeSource(source, true, NOW + 2 * HOUR), { lastOkAt: NOW + 2 * HOUR })
  assert.equal(isSourceCurrent({ lastOkAt: NOW }, NOW + 29 * 60_000), true)
  assert.equal(isSourceCurrent({ lastOkAt: NOW }, NOW + 31 * 60_000), false)
  assert.equal(isSourceCurrent({ lastOkAt: NOW, failingSince: NOW + 60_000 }, NOW + 2 * 60_000), false)
  assert.equal(isSourceCurrent({}, NOW), false)
})

test('outage: one notice after 30 minutes of failure, not again for the same outage', () => {
  const source = { failingSince: NOW, error: 'TaskGod: HTTP 500' }
  assert.equal(outageNotice(source, NOW + 29 * 60_000), null)
  const notice = outageNotice(source, NOW + 30 * 60_000)
  assert.deepEqual(notice, {
    since: NOW,
    message: { title: 'TaskGodを読めません', text: 'TaskGodを30分以上読めていません（TaskGod: HTTP 500）。直るまでTaskGodのお知らせは届きません。' }
  })
  assert.equal(outageNotice({ ...source, notifiedFor: NOW }, NOW + HOUR), null)
  // A good read within the last 30 minutes means it is not down.
  assert.equal(outageNotice({ ...source, lastOkAt: NOW + 10 * 60_000 }, NOW + 31 * 60_000), null)
  assert.equal(outageNotice({ lastOkAt: NOW }, NOW + HOUR), null)
})

test('the default digest counts open TaskGod cases as 未確認, unnamed, as Orchimera’s dot did', () => {
  const cases = ingestTaskGodTasks([], [task('a', 5), task('b', -3), task('gone', 30)], NOW)
  const closed = ingestTaskGodTasks(cases, [task('a', 5), task('b', -3)], NOW)
  const digest = buildUnconfirmedDigest(closed, 'evening')
  assert.deepEqual(digest, {
    kind: 'evening',
    title: '夕方のまとめ',
    text: '【未確認】2件（同期・担当・返信状況は未確認。本人の未対応とは限りません）\n・ほか2件',
    sections: [{ heading: '未確認', caseIds: ['task:taskgod:a', 'task:taskgod:b'] }]
  })
  assert.equal(buildUnconfirmedDigest(closed.filter((entry) => entry.state === 'done'), 'morning'), null)
})
