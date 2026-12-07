// The person's two deadline commands (switch the due ladder on/off, show the state) and the morning
// digest record when TaskGod is not connected. Fake clock, fake TaskGod (fetch), fake plugin storage,
// secrets and notifier; no real TaskGod, notification, profile or environment. Tokyo time.
process.env.TZ = 'Asia/Tokyo'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import {
  createDeadlineLoop,
  DEADLINE_STATUS_COMMAND,
  registerDeadlineCommands,
  RINGING_KEY,
  STATE_KEY,
  TOGGLE_RINGING_COMMAND
} from '../../plugins/orchimera-taskgod/worker/deadline-loop.mjs'
import { createTaskGodClient } from '../../plugins/orchimera-taskgod/worker/taskgod-client.mjs'

const TOKEN = 'tg_secret_token_commands'
const MIN = 60_000
const HOUR = 60 * MIN
const at = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms) => new Date(ms).toISOString()
const PLUGIN = new URL('../../plugins/orchimera-taskgod/', import.meta.url)

function world({ rows = [], start = at(9, 10), connected = true, ringing = 'unset' } = {}) {
  const tasks = { rows, fail: null }
  const hostStore = new Map(connected ? [['connection', { api: 'https://taskgod.example' }]] : [])
  const orca = {
    log: () => {},
    host: {
      call: async (method, params) => {
        if (method === 'storage.get') return { value: hostStore.get(params.key) ?? null }
        if (method === 'storage.set') return void hostStore.set(params.key, params.value)
        if (method === 'secrets.get') return { value: connected ? TOKEN : null }
        throw new Error(`unexpected ${method}`)
      }
    }
  }
  const client = createTaskGodClient(orca, {
    fetch: async () => {
      if (tasks.fail) throw tasks.fail
      return { ok: true, status: 200, json: async () => tasks.rows }
    },
    importConnection: () => null
  })
  const storage = new Map(ringing === 'unset' ? [] : [[RINGING_KEY, ringing]])
  const sent = []
  const clock = { now: start }
  const make = (overrides = {}) =>
    createDeadlineLoop({
      client,
      storage: { get: async (key) => storage.get(key) ?? null, set: async (key, value) => void storage.set(key, structuredClone(value)) },
      notify: async (message) => void sent.push(message),
      now: () => clock.now,
      ...overrides
    })
  return { tasks, storage, sent, clock, hostStore, loop: make(), make }
}

const row = (id, due) => ({ id, title: `Task ${id}`, status: 'doing', due_at: iso(due) })
const DIGESTS = new Set(['朝のまとめ', '夕方のまとめ'])
const notices = (sent) => sent.map((m) => m.title).filter((title) => !DIGESTS.has(title))

test('both manifests declare the two commands the worker registers, with Japanese titles', () => {
  for (const file of ['orca-plugin.template.json', 'orca-plugin.json'].filter((f) => existsSync(new URL(f, PLUGIN)))) {
    const manifest = JSON.parse(readFileSync(new URL(file, PLUGIN), 'utf8'))
    const byId = Object.fromEntries(manifest.contributes.commands.map((c) => [c.id, c.title]))
    assert.equal(byId[TOGGLE_RINGING_COMMAND], 'TaskGod: 期限リマインドを鳴らす／鳴らさないを切り替える', file)
    assert.equal(byId[DEADLINE_STATUS_COMMAND], 'TaskGod: 期限リマインドの状態', file)
    // The receiver's commands are still there.
    assert.ok(byId['taskgod.cycleMode'] && byId['taskgod.status'], file)
  }
  const registered = new Map()
  registerDeadlineCommands({ register: (id, handler) => registered.set(id, handler) }, world().loop)
  assert.deepEqual([...registered.keys()], [TOGGLE_RINGING_COMMAND, DEADLINE_STATUS_COMMAND])
})

test('the switch alternates true and false; missing or invalid turns it on, and says what it was', async () => {
  const w = world()
  const registered = new Map()
  registerDeadlineCommands({ register: (id, handler) => registered.set(id, handler) }, w.loop)
  const toggle = () => registered.get(TOGGLE_RINGING_COMMAND)({}, {})
  assert.match(await toggle(), /「鳴らす」に切り替えました（前: 未設定（鳴らさない））/)
  assert.equal(w.storage.get(RINGING_KEY), true)
  assert.match(await toggle(), /「鳴らさない」に切り替えました（前: 鳴らす）/)
  assert.equal(w.storage.get(RINGING_KEY), false)
  assert.match(await toggle(), /「鳴らす」に切り替えました（前: 鳴らさない）/)
  for (const invalid of ['true', 1, { on: true }]) {
    w.storage.set(RINGING_KEY, invalid)
    assert.match(await toggle(), /「鳴らす」に切り替えました（前: 不正な値（鳴らさない））/)
    assert.equal(w.storage.get(RINGING_KEY), true)
  }
})

test('turning it on rings nothing already passed; only later steps ring, from the next tick', async () => {
  const due = at(10, 12)
  const w = world({ rows: [row('a', due), row('b', at(10, 20))], start: due - 23 * HOUR })
  // Off: hours go by with the 24-hour step of a passed and the morning count sent.
  for (const now of [due - 23 * HOUR, due - 22 * HOUR, due - 3 * HOUR]) {
    w.clock.now = now
    await w.loop.tick()
  }
  assert.deepEqual(notices(w.sent), [])
  await w.loop.toggleRinging()
  w.clock.now += MIN
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), [], 'the 24-hour steps passed while off do not ring')
  w.clock.now = due - 2 * HOUR
  await w.loop.tick()
  w.clock.now = due - 90 * MIN
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), ['あと2時間の期限'])
  w.clock.now = due + MIN
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), ['あと2時間の期限', '期限を過ぎたもの'])
  // Turning it off again silences the ladder from the next tick.
  await w.loop.toggleRinging()
  w.clock.now = at(10, 18, 30)
  await w.loop.tick()
  assert.deepEqual(notices(w.sent), ['あと2時間の期限', '期限を過ぎたもの'])
})

test('the switch waits for a running tick, so the steps it settles are not overwritten', async () => {
  const due = at(10, 12)
  const w = world({ rows: [row('a', due)], start: due - 3 * HOUR })
  await w.loop.tick() // the case is in storage, its 24-hour step passed
  let release
  const slow = w.make({
    storage: {
      get: async (key) => {
        if (key === STATE_KEY && !release) await new Promise((resolve) => (release = resolve))
        return w.storage.get(key) ?? null
      },
      set: async (key, value) => void w.storage.set(key, structuredClone(value))
    }
  })
  w.clock.now += 6 * MIN
  const ticking = slow.tick()
  await new Promise((resolve) => setImmediate(resolve))
  const toggling = slow.toggleRinging()
  release()
  await ticking
  await toggling
  assert.ok(w.storage.get(STATE_KEY).cases[0].firedRules.some((key) => key.endsWith(':due-24h')))
  w.clock.now += MIN
  await slow.tick()
  assert.deepEqual(notices(w.sent), [])
})

test('the state shows the setting, reads, failures, counts and today’s digests, and nothing secret', async () => {
  const w = world({ rows: [row('a', at(10, 12)), row('b', at(11, 12)), { id: 'c', title: 'Undated', status: 'doing', due_at: null }], start: at(9, 8) })
  const events = [
    { id: 'e1', calendarId: 'primary', title: '社外秘の会議', start: iso(at(9, 15)), end: iso(at(9, 16)), allDay: false, attendees: 2, status: 'confirmed', updated: 'u1' },
    { id: 'e2', calendarId: 'primary', title: 'far', start: iso(at(30, 15)), end: iso(at(30, 16)), allDay: false, attendees: 1, status: 'confirmed', updated: 'u1' }
  ]
  let calendarFail = null
  const loop = w.make({
    calendar: { read: async () => (calendarFail ? { source: 'unavailable', events: [], error: calendarFail } : { source: 'ok', events }) }
  })
  await loop.tick()
  w.tasks.fail = new Error(`refused ${TOKEN}`)
  calendarFail = `token.json broken ${TOKEN}`
  w.clock.now = at(9, 8, 20)
  await loop.tick()
  const status = await loop.status()
  assert.deepEqual(status, {
    ringing: '鳴らさない',
    taskgod: { lastOkAt: iso(at(9, 8)), failing: true },
    calendar: { lastOkAt: iso(at(9, 8)), failing: true },
    openTaskGodDeadlines: 2,
    eventsNext14Days: 1,
    digestsToday: { morning: true, evening: false }
  })
  const registered = new Map()
  registerDeadlineCommands({ register: (id, handler) => registered.set(id, handler) }, loop)
  const text = await registered.get(DEADLINE_STATUS_COMMAND)({}, {})
  assert.deepEqual(JSON.parse(text), status)
  for (const secret of [TOKEN, 'tg_', 'refused', 'broken', '社外秘', 'Task a', 'taskgod.example']) assert.ok(!text.includes(secret), secret)
})

test('the state of a fresh install says off, never read, nothing counted', async () => {
  const w = world({ connected: false })
  assert.deepEqual(await w.loop.status(), {
    ringing: '鳴らさない',
    taskgod: { lastOkAt: null, failing: false },
    calendar: { lastOkAt: null, failing: false },
    openTaskGodDeadlines: 0,
    eventsNext14Days: 0,
    digestsToday: { morning: false, evening: false }
  })
})

test('a morning with nothing to send records no digest, so connecting TaskGod later that morning still gets one', async () => {
  const w = world({ connected: false, rows: [row('a', at(10, 12))], start: at(9, 8) })
  const loop = w.make({ calendar: { read: async () => ({ source: 'ok', events: [] }) } })
  await loop.tick()
  assert.deepEqual(w.sent, [])
  assert.equal(w.storage.get(STATE_KEY).digests.morning, undefined)
  // TaskGod gets connected at 10:00: the morning digest still comes, once.
  w.hostStore.set('connection', { api: 'https://taskgod.example' })
  const connected = createTaskGodClient(
    {
      log: () => {},
      host: {
        call: async (method, params) =>
          method === 'secrets.get' ? { value: TOKEN } : method === 'storage.get' ? { value: w.hostStore.get(params.key) ?? null } : undefined
      }
    },
    { fetch: async () => ({ ok: true, status: 200, json: async () => w.tasks.rows }), importConnection: () => null }
  )
  const later = w.make({ client: connected, calendar: { read: async () => ({ source: 'ok', events: [] }) } })
  w.clock.now = at(9, 10)
  await later.tick()
  w.clock.now = at(9, 10, 1)
  await later.tick()
  assert.deepEqual(w.sent, [{ title: '朝のまとめ', text: '【未確認】1件（同期・担当・返信状況は未確認。本人の未対応とは限りません）\n・ほか1件' }])
  assert.equal(w.storage.get(STATE_KEY).digests.morning, '2026-11-09')
})
