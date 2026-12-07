// The TaskGod deadline loop end to end with a fake clock, fake TaskGod (fetch), fake plugin storage
// and secrets, and a fake notifier: no real TaskGod, notification, profile or environment. The
// TaskGod client is the real one, given the fake fetch and no connection import.
// Ported from Orchimera's dot-case-tick.test.ts and dot-taskgod.test.ts (reads). Tokyo time.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeadlineLoop, RINGING_KEY, STATE_KEY } from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'
import { createTaskGodClient } from '../../plugins/orchimera-taskgod/worker/taskgod-client.mjs'

const TOKEN = 'tg_secret_token_123'
const MIN = 60_000
const HOUR = 60 * MIN
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms) => new Date(ms).toISOString()

/** The plugin host as the client sees it: storage (connection) and secrets (token). */
function fakeOrca({ connected = true } = {}) {
  const store = new Map(connected ? [['connection', { api: 'https://taskgod.example/', web: 'https://web.example' }]] : [])
  const secrets = new Map(connected ? [['token', TOKEN]] : [])
  const logs = []
  return {
    logs,
    store,
    log: (line) => logs.push(line),
    host: {
      call: async (method, params) => {
        if (method === 'storage.get') return { value: store.get(params.key) ?? null }
        if (method === 'storage.set') return void store.set(params.key, params.value)
        if (method === 'secrets.get') return { value: secrets.get(params.key) ?? null }
        if (method === 'secrets.set') return void secrets.set(params.key, params.value)
        throw new Error(`unexpected host call ${method}`)
      }
    }
  }
}

/** Fake TaskGod: `rows` is the task list; `fail` makes the next reads fail with it. */
function fakeTaskGod(rows = []) {
  const state = { rows, fail: null, status: 200, calls: [] }
  state.fetch = async (url, init) => {
    state.calls.push({ url, init })
    if (state.fail) throw state.fail
    return { ok: state.status === 200, status: state.status, json: async () => state.rows, text: async () => JSON.stringify(state.rows) }
  }
  return state
}

const row = (id, due, extra = {}) => ({ id, title: `Task ${id}`, status: 'doing', due_at: due === null ? null : iso(due), ...extra })

/** ringing: the person's `deadlineRinging` setting as stored ('unset': never set). */
function setup({ rows = [], connected = true, start = at(9, 10), ringing = true } = {}) {
  const taskgod = fakeTaskGod(rows)
  const orca = fakeOrca({ connected })
  const client = createTaskGodClient(orca, { fetch: taskgod.fetch, importConnection: () => null })
  const storage = new Map(ringing === 'unset' ? [] : [[RINGING_KEY, ringing]])
  const sent = []
  const logs = []
  const clock = { now: start }
  const make = (overrides = {}) =>
    createDeadlineLoop({
      client,
      storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, structuredClone(value)) },
      notify: async (message) => void sent.push(message),
      log: (line) => logs.push(line),
      now: () => clock.now,
      ...overrides
    })
  return { taskgod, orca, client, storage, sent, logs, clock, loop: make(), make }
}

const titles = (sent) => sent.map((message) => message.title)
const DIGESTS = new Set(['朝のまとめ', '夕方のまとめ'])
const notices = (sent) => titles(sent).filter((title) => !DIGESTS.has(title))
const digests = (sent) => titles(sent).filter((title) => DIGESTS.has(title))

// The TaskGod read --------------------------------------------------------------------------------
test('the task read sends the token as a bearer to /api/tasks, with a 15 s timeout, and keeps it 5 minutes', async () => {
  const taskgod = fakeTaskGod([row('a', at(10, 9))])
  const client = createTaskGodClient(fakeOrca(), { fetch: taskgod.fetch, importConnection: () => null })
  const first = await client.readTasks(at(9, 10))
  assert.equal(first.fresh, true)
  assert.equal(first.result.kind, 'ok')
  assert.deepEqual(first.result.tasks.map((t) => t.id), ['a'])
  assert.equal(taskgod.calls[0].url, 'https://taskgod.example/api/tasks')
  assert.equal(taskgod.calls[0].init.headers.Authorization, `Bearer ${TOKEN}`)
  assert.ok(taskgod.calls[0].init.signal instanceof AbortSignal)
  assert.equal((await client.readTasks(at(9, 10, 4))).fresh, false)
  assert.equal(taskgod.calls.length, 1)
  assert.equal((await client.readTasks(at(9, 10, 5))).fresh, true)
  assert.equal(taskgod.calls.length, 2)
})

test('the task read is unavailable when TaskGod refuses, is down or answers something else; the token never shows', async () => {
  const taskgod = fakeTaskGod()
  const client = createTaskGodClient(fakeOrca(), { fetch: taskgod.fetch, importConnection: () => null })
  taskgod.status = 401
  assert.deepEqual((await client.readTasks(0)).result, { kind: 'unavailable', error: 'TaskGod: トークンが無効です', at: 0 })
  taskgod.status = 200
  taskgod.rows = { error: 'nope' }
  assert.match((await client.readTasks(10 * MIN)).result.error, /タスク一覧ではありません/)
  taskgod.fail = new Error(`connect failed for Bearer ${TOKEN}`)
  const down = (await client.readTasks(20 * MIN)).result
  assert.equal(down.kind, 'unavailable')
  assert.doesNotMatch(down.error, new RegExp(TOKEN))
  assert.match(down.error, /\*\*\*/)
})

test('without a connection nothing is read', async () => {
  const taskgod = fakeTaskGod()
  const client = createTaskGodClient(fakeOrca({ connected: false }), { fetch: taskgod.fetch, importConnection: () => null })
  assert.equal((await client.readTasks(0)).result.kind, 'unconfigured')
  assert.equal(taskgod.calls.length, 0)
})

// The loop ----------------------------------------------------------------------------------------
test('first tick: an old backlog goes only to the digest, a fresh deadline rings once', async () => {
  const w = setup({ rows: [row('old', at(9, 10) - 30 * 24 * HOUR), row('soon', at(10, 6))], start: at(9, 10) })
  assert.equal(await w.loop.tick(), 'sent')
  assert.deepEqual(titles(w.sent), ['明日までの期限', '朝のまとめ'])
  assert.match(w.sent[0].text, /^Task soon（/)
  assert.match(w.sent[1].text, /Task old（/)
  assert.match(w.sent[1].text, /Task soon（/)
  w.clock.now += MIN
  assert.equal(await w.loop.tick(), 'quiet')
  assert.equal(w.sent.length, 2)
})

test('each step of the ladder rings once, the latest step only', async () => {
  const due = at(10, 15)
  const w = setup({ rows: [row('a', due)], start: at(9, 13) })
  await w.loop.tick()
  assert.deepEqual(titles(w.sent), [])
  w.clock.now = due - 24 * HOUR
  await w.loop.tick()
  w.clock.now += MIN
  await w.loop.tick()
  assert.deepEqual(titles(w.sent), ['明日までの期限'])
  w.clock.now = due - 2 * HOUR
  await w.loop.tick()
  w.clock.now = due - HOUR
  await w.loop.tick()
  w.clock.now = due + MIN
  await w.loop.tick()
  w.clock.now = due + 10 * MIN
  await w.loop.tick()
  assert.deepEqual(titles(w.sent), ['明日までの期限', 'あと2時間の期限', '期限を過ぎたもの'])
})

test('several deadlines at once come as one notification', async () => {
  const w = setup({ rows: [row('a', at(9, 14)), row('b', at(9, 15)), row('c', at(9, 16))], start: at(9, 13) })
  await w.loop.tick()
  // One notification: a and b under one heading, c (3 hours away, its 24 h step) under another.
  assert.equal(w.sent.length, 1)
  assert.equal(w.sent[0].title, 'お知らせ3件')
  assert.match(w.sent[0].text, /^【あと2時間の期限】\n・Task a（[^\n]*\n・Task b（[^\n]*\n\n【明日までの期限】\n・Task c（/)
})

test('quiet hours hold a deadline until the first tick after 7:00', async () => {
  const due = at(11, 1)
  const w = setup({ rows: [row('night', due)], start: at(9, 22) })
  await w.loop.tick()
  w.clock.now = due - 24 * HOUR // 1:00 on the 10th
  await w.loop.tick()
  w.clock.now = at(10, 6, 59)
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), [])
  w.clock.now = at(10, 7)
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), ['明日までの期限'])
})

test('morning and evening digests come once each; a missed window is skipped', async () => {
  const w = setup({ rows: [row('a', at(10, 20))], start: at(9, 8) })
  await w.loop.tick()
  w.clock.now = at(9, 8, 1)
  await w.loop.tick()
  w.clock.now = at(9, 18)
  await w.loop.tick()
  w.clock.now = at(9, 22, 59)
  await w.loop.tick()
  assert.deepEqual(digests(w.sent), ['朝のまとめ', '夕方のまとめ'])
  assert.deepEqual(w.storage.get(STATE_KEY).digests, { morning: '2026-11-09', evening: '2026-11-09' })
  // The next day the computer comes back at 13:00: the missed morning digest is not sent late.
  w.clock.now = at(10, 13)
  await w.loop.tick()
  assert.deepEqual(digests(w.sent), ['朝のまとめ', '夕方のまとめ'])
})

// CYCLE-021: a digest is recorded only when one is sent (it was recorded either way before).
test('an empty digest is not sent, and its day is not recorded', async () => {
  const w = setup({ rows: [], start: at(9, 8) })
  await w.loop.tick()
  assert.deepEqual(w.sent, [])
  assert.equal(w.storage.get(STATE_KEY).digests.morning, undefined)
})

test('an unreadable TaskGod is reported once after 30 minutes, and again only after it recovered and failed anew', async () => {
  const w = setup({ rows: [row('a', at(12, 10))], start: at(9, 13) })
  w.taskgod.fail = new Error(`ECONNREFUSED ${TOKEN}`)
  for (let minute = 0; minute <= 60; minute += 1) {
    w.clock.now = at(9, 13) + minute * MIN
    await w.loop.tick()
  }
  assert.deepEqual(titles(w.sent), ['TaskGodを読めません'])
  assert.match(w.sent[0].text, /30分以上読めていません/)
  w.taskgod.fail = null
  w.clock.now = at(9, 14, 10)
  await w.loop.tick()
  assert.deepEqual(w.storage.get(STATE_KEY).source, { lastOkAt: at(9, 14, 10) })
  w.taskgod.fail = new Error('down again')
  for (let minute = 15; minute <= 60; minute += 1) {
    w.clock.now = at(9, 14, 0) + minute * MIN
    await w.loop.tick()
  }
  assert.deepEqual(titles(w.sent), ['TaskGodを読めません', 'TaskGodを読めません'])
  // The token never reaches a notice, the saved record or a log line.
  const everything = JSON.stringify([w.sent, [...w.storage.entries()], w.logs])
  assert.ok(!everything.includes(TOKEN))
})

test('deadlines from a read older than 30 minutes are not announced; the digest counts them as 未確認', async () => {
  const due = at(10, 12)
  const w = setup({ rows: [row('a', due)], start: at(9, 9) })
  await w.loop.tick() // morning digest
  w.taskgod.fail = new Error('down')
  w.clock.now = due - 24 * HOUR + 10 * MIN // 12:10, the last good read was at 9:00
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), [])
  w.clock.now = at(9, 18)
  await w.loop.tick()
  const evening = w.sent.find((message) => message.title === '夕方のまとめ')
  assert.equal(evening.text, '【未確認】1件（同期・担当・返信状況は未確認。本人の未対応とは限りません）\n・ほか1件')
})

test('a restart does not send the same step again', async () => {
  const due = at(10, 12)
  const w = setup({ rows: [row('a', due)], start: due - 24 * HOUR })
  await w.loop.tick()
  assert.deepEqual(titles(w.sent), ['明日までの期限'])
  w.loop.stop()
  // A new worker: new client (no cache), new loop, the same plugin storage.
  const client = createTaskGodClient(w.orca, { fetch: w.taskgod.fetch, importConnection: () => null })
  const again = w.make({ client })
  w.clock.now += MIN
  await again.tick()
  assert.deepEqual(titles(w.sent), ['明日までの期限'])
})

test('the record is saved before sending, so a failed notification does not ring again', async () => {
  const due = at(10, 12)
  const w = setup({ rows: [row('a', due)], start: due - 24 * HOUR })
  const order = []
  const loop = w.make({
    storage: {
      get: async (key) => w.storage.get(key) ?? null,
      set: async (key, value) => {
        order.push('save')
        w.storage.set(key, structuredClone(value))
      }
    },
    notify: async () => {
      order.push('notify')
      throw new Error('notifier down')
    }
  })
  await loop.tick()
  assert.deepEqual(order, ['save', 'notify'])
  w.clock.now += MIN
  await loop.tick()
  assert.deepEqual(order, ['save', 'notify'])
  assert.match(w.logs.join('\n'), /notification failed/)
})

test('without a TaskGod connection nothing is read or sent', async () => {
  const w = setup({ connected: false, rows: [row('a', at(9, 11))], start: at(9, 10) })
  assert.equal(await w.loop.tick(), 'unconfigured')
  assert.equal(w.taskgod.calls.length, 0)
  assert.deepEqual(w.sent, [])
  assert.equal(w.storage.has(STATE_KEY), false)
})

test('ticks never overlap, and a failing tick is logged sparingly without stopping the loop', async () => {
  const w = setup({ rows: [], start: at(9, 13) })
  let release
  const slow = w.make({
    storage: { get: (key) => (key === STATE_KEY ? new Promise((resolve) => (release = () => resolve(null))) : Promise.resolve(null)), set: async () => {} }
  })
  const first = slow.tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(await slow.tick(), 'busy')
  release()
  assert.equal(await first, 'quiet')
  const broken = w.make({ storage: { get: async () => { throw new Error('storage gone') }, set: async () => {} } })
  for (let i = 0; i < 5; i++) {
    w.clock.now += MIN
    assert.equal(await broken.tick(), 'failed')
  }
  assert.equal(w.logs.filter((line) => line.includes('storage gone')).length, 1)
  w.clock.now += 10 * MIN
  await broken.tick()
  assert.equal(w.logs.filter((line) => line.includes('storage gone')).length, 2)
})

test('start runs a tick every 60 seconds on an unref timer, and stop clears it', async () => {
  const w = setup({ rows: [] })
  const timers = []
  const cleared = []
  const loop = w.make({
    setIntervalFn: (fn, ms) => {
      const timer = { fn, ms, unref() { this.unrefed = true } }
      timers.push(timer)
      return timer
    },
    clearIntervalFn: (timer) => cleared.push(timer)
  })
  loop.start()
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 60_000)
  assert.equal(timers[0].unrefed, true)
  loop.stop()
  assert.deepEqual(cleared, timers)
  assert.equal(await loop.tick(), 'busy')
})

// The default (no choice made): Orchimera's dot behaviour --------------------------------------------
test('by default no due ladder rings and the digest only counts TaskGod cases as 未確認', async () => {
  const w = setup({ ringing: 'unset', rows: [row('old', at(9, 8) - 30 * 24 * HOUR), row('soon', at(10, 6)), row('later', at(20, 9))], start: at(9, 8) })
  await w.loop.tick()
  assert.deepEqual(w.sent, [
    { title: '朝のまとめ', text: '【未確認】3件（同期・担当・返信状況は未確認。本人の未対応とは限りません）\n・ほか3件' }
  ])
  for (const now of [at(9, 12), at(10, 4, 30), at(10, 6, 1), at(10, 8)]) {
    w.clock.now = now
    await w.loop.tick()
  }
  // No ladder step at 24 h, 2 h or past due; the next morning counts them again, by number only.
  assert.deepEqual(titles(w.sent), ['朝のまとめ', '朝のまとめ'])
  assert.doesNotMatch(JSON.stringify(w.sent), /Task /)
  assert.deepEqual(w.storage.get(STATE_KEY).cases.flatMap((entry) => entry.firedRules.filter((key) => !key.startsWith(`due:${iso(at(9, 8) - 30 * 24 * HOUR)}`))), [])
})

test('by default the outage notice still comes once', async () => {
  const w = setup({ ringing: 'unset', rows: [], start: at(9, 13) })
  w.taskgod.fail = new Error('down')
  for (let minute = 0; minute <= 45; minute += 1) {
    w.clock.now = at(9, 13) + minute * MIN
    await w.loop.tick()
  }
  assert.deepEqual(titles(w.sent), ['TaskGodを読めません'])
})

test('only a stored true turns the ladder on; anything else, or an unreadable setting, keeps it off', async () => {
  const due = at(10, 12)
  for (const ringing of ['unset', null, false, 'true', 1, { on: true }]) {
    const w = setup({ ringing, rows: [row('a', due)], start: due - 24 * HOUR })
    await w.loop.tick()
    assert.deepEqual(notices(w.sent), [], String(ringing))
  }
  const broken = setup({ rows: [row('a', due)], start: due - 24 * HOUR })
  const loop = broken.make({
    storage: {
      get: async (key) => {
        if (key === RINGING_KEY) throw new Error('unreadable')
        return broken.storage.get(key) ?? null
      },
      set: async (key, value) => void broken.storage.set(key, value)
    }
  })
  await loop.tick()
  assert.deepEqual(notices(broken.sent), [])
  const on = setup({ ringing: true, rows: [row('a', due)], start: due - 24 * HOUR })
  await on.loop.tick()
  assert.deepEqual(notices(on.sent), ['明日までの期限'])
})

test('a tick still running when the loop stops writes nothing', async () => {
  const w = setup({ rows: [row('a', at(10, 6))], start: at(9, 10) })
  let release
  const writes = []
  const loop = w.make({
    storage: {
      get: (key) => (key === STATE_KEY ? new Promise((resolve) => (release = () => resolve(null))) : Promise.resolve(w.storage.get(key) ?? null)),
      set: async (key, value) => void writes.push([key, value])
    }
  })
  const running = loop.tick()
  await new Promise((resolve) => setImmediate(resolve))
  loop.stop()
  release()
  assert.equal(await running, 'stopped')
  assert.deepEqual(writes, [])
  assert.deepEqual(w.sent, [])
})
