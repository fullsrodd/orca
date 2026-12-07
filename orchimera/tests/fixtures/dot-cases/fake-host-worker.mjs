#!/usr/bin/env node
// The real taskgod worker (main.mjs activate) under a FAKE plugin host, for the wiring tests: an
// in-memory storage and secrets, notifications.show only recorded (no OS notification), commands
// kept in a map, a made-up TaskGod API on 127.0.0.1, and a fake clock. Run it only with a temp HOME,
// ORCHIMERA_RUN_DIR, ORCHIMERA_LEGACY_USER_DATA and ORCA_DOT_GOOGLE_OAUTH_DIR (the test sets them),
// so nothing of the owner's is read. The receiver mode is forced 'off' through activate's test-only
// option, so the owner's ~/.orchimera/taskgod-mode is not read and no run is dispatched.
// stdin: one JSON command per line → one JSON reply per line on stdout:
//   {cmd:'advance', ms} | {cmd:'tick'} (runs the deadline loop's tick and waits for it) |
//   {cmd:'status'} | {cmd:'stop'}. Events: {ready}, {notify:{title, body}}, {log}.
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)

// The fake clock (Date.now only; timers stay real).
let offset = Number(process.env.FAKE_NOW) - Date.now()
const realNow = Date.now.bind(Date)
Date.now = () => realNow() + offset

// Capture the deadline loop's interval so a test can run its tick on demand.
const intervals = []
globalThis.setInterval = (fn, ms) => {
  const handle = { fn, ms, unref() { return handle }, ref() { return handle } }
  intervals.push(handle)
  return handle
}
globalThis.clearInterval = (handle) => {
  const index = intervals.indexOf(handle)
  if (index >= 0) intervals.splice(index, 1)
}

// A made-up TaskGod: no task on the first read, then one task due in 20 hours.
let taskReads = 0
const api = createServer((req, res) => {
  if (req.url !== '/api/tasks') return res.writeHead(404).end()
  taskReads += 1
  const tasks = taskReads === 1 ? [] : [{ id: 't1', title: '架空の締切', status: 'doing', due_at: new Date(Date.now() + 20 * 3_600_000).toISOString(), project_name: null, updated_at: null, deleted_at: null }]
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(tasks))
})
await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))

const storage = new Map(Object.entries(JSON.parse(process.env.FAKE_STORAGE || '{}')))
storage.set('connection', { api: `http://127.0.0.1:${api.address().port}` })
storage.set('deadlineRinging', true)
const commands = new Map()
const orca = {
  log: (message) => say({ log: String(message) }),
  commands: { register: (name, fn) => commands.set(name, fn) },
  host: {
    call: async (method, params = {}) => {
      if (method === 'storage.get') return { value: structuredClone(storage.get(params.key) ?? null) }
      if (method === 'storage.set') return void storage.set(params.key, structuredClone(params.value))
      if (method === 'secrets.get') return { value: 'fake-taskgod-token' }
      if (method === 'secrets.set') return {}
      if (method === 'notifications.show') return void say({ notify: { title: params.title, body: params.body } })
      if (method === 'statusBar.update') return {}
      throw new Error(`fake host: ${method} is not provided`)
    }
  }
}

const { default: activate } = await import(pathToFileURL(process.env.MAIN_PATH).href)
const deactivate = await activate(orca, { readForcedMode: () => 'off' })
say({ ready: true, intervals: intervals.length })

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', async (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (line.trim()) await handle(JSON.parse(line))
  }
})

async function handle({ cmd, ms }) {
  if (cmd === 'advance') {
    offset += ms
    return say({ advanced: true })
  }
  if (cmd === 'tick') {
    // The deadline loop's interval callback, then its exclusive section as a barrier: the toggle
    // waits for the running tick; toggled twice, the setting ends where it was.
    for (const handle of [...intervals]) handle.fn()
    const toggle = commands.get('taskgod.deadlineRinging.toggle')
    await toggle()
    await toggle()
    return say({ ticked: true })
  }
  if (cmd === 'status') return say({ status: JSON.parse(await commands.get('taskgod.deadlineStatus')()) })
  if (cmd === 'stop') {
    await deactivate()
    api.close()
    say({ stopped: true })
    process.exit(0)
  }
}
