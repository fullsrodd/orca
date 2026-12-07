// Focused integration test: fake Chrome extension → native host → plugin worker → CDP commands.
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..', '..')
const electron = '/Users/furutanidaiki/orca/node_modules/.bin/electron'
const fake = resolve(here, 'fake-extension.cjs')
const host = resolve(repo, 'plugins/orchimera-browser/native-host/host.mjs')
const runDir = process.env.ORCHIMERA_RUN_DIR ?? resolve(process.env.HOME, '.orchimera/run')
const chromeSocket = resolve(runDir, 'chrome-relay.sock')
const workerSocket = resolve(runDir, 'browser.sock')

const http = createHttpServer((_request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8')
  response.end(`<!doctype html><title>Chrome relay test</title>
    <label>宛先 <input id="recipient" value=""></label>
    <button id="send">送信</button><div id="result"></div>
    <script>send.onclick=()=>result.textContent='sent:'+recipient.value</script>`)
})
http.listen(0, '127.0.0.1')
await once(http, 'listening')
const url = `http://127.0.0.1:${http.address().port}/`

const extension = spawn(electron, [fake, host, chromeSocket], {
  env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
  stdio: ['pipe', 'pipe', 'pipe']
})
extension.stderr.on('data', (chunk) => process.stderr.write(chunk))
let output = ''
extension.stdout.setEncoding('utf8')
extension.stdout.on('data', (chunk) => { output += chunk })
const command = (value) => extension.stdin.write(`${JSON.stringify(value)}\n`)

function worker(request, timeoutMs = 30_000) {
  return new Promise((resolvePromise, reject) => {
    const socket = createConnection(workerSocket)
    let buffer = ''
    const timeout = setTimeout(() => {
      socket.destroy()
      reject(new Error(`worker timeout: ${request.method ?? request.op}`))
    }, timeoutMs)
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end < 0) return
      clearTimeout(timeout)
      socket.destroy()
      const reply = JSON.parse(buffer.slice(0, end))
      if (!reply.ok) reject(Object.assign(new Error(reply.error), { code: reply.code }))
      else resolvePromise(reply.result ?? reply)
    })
    socket.on('error', reject)
  })
}
const chrome = (method, params = {}, timeoutMs) => worker({ op: 'chrome', method, params }, timeoutMs)
const waitFor = async (check, label, timeoutMs = 20_000) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`timed out: ${label}`)
}
const assert = (condition, message) => { if (!condition) throw new Error(message) }

try {
  await waitFor(() => output.includes('"event":"ready"'), 'fake extension ready')
  await waitFor(async () => (await worker({ op: 'ping' }).catch(() => null))?.chrome === true, 'Chrome connected')
  const opened = await chrome('open', { url, worktreeId: 'test-worktree' })
  assert(opened.browserPageId.startsWith('chrome:'), 'open must return a chrome page id')
  const page = opened.browserPageId
  const snapshot = await chrome('snapshot', { page })
  assert(snapshot.snapshot.includes('送信'), 'snapshot must include the send button')
  await chrome('fill', { page, element: '#recipient', value: 'Alice' })
  let stopped = false
  try {
    await chrome('click', { page, element: '#send' })
  } catch (error) {
    stopped = error.code === 'browser_confirmation_required'
  }
  assert(stopped, 'irreversible send must stop without approval')
  const clicked = await chrome('click', { page, element: '#send', approval: '本人「Aliceに送信して」・宛先Alice' })
  assert(clicked.notice?.includes('本人の承認'), 'approved send must report the approval')
  await chrome('wait', { page, text: 'sent:Alice', timeoutMs: 5_000 })
  const handed = chrome('handoff', { page, reason: 'ログインしてください', timeoutMs: 20_000 }, 30_000)
  await waitFor(() => {
    command({ do: 'state', last: 10 })
    return output.includes('"op":"tab.mirror"') && output.includes('"on":true')
  }, 'handoff mirror')
  command({ do: 'person', kind: 'person.input', tab: Number(page.split(':').at(-1)) })
  const handoff = await handed
  assert(handoff.outcome === 'resumed', `handoff must resume after quiet input (got ${handoff.outcome})`)
  await waitFor(() => {
    command({ do: 'state', last: 10 })
    return output.includes('"mirrored":false')
  }, 'debugger restored after hand-back')
  await chrome('close', { page })
  console.log(JSON.stringify({ ok: true, checked: ['connect', 'open', 'snapshot', 'fill', 'irreversible-stop', 'approved-click', 'wait', 'handoff', 'close'] }))
} finally {
  command({ do: 'quit' })
  extension.kill('SIGTERM')
  http.close()
}
