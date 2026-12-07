// MCP `notifications/cancelled`: after a cancel, no new browser action is sent for that request.
// Boundaries: (a) accepted but not started, (b) before a command is sent, (c) after an action was
// sent (left to finish, no reply), (d) after completion (ignored). Fake CLI and fake relay only;
// the one real child process is a throwaway script in TEST_TMPDIR. No Orca, worker or browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'cancellation-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

// A stand-in `orca` for the one test that runs a real child: `wait` records its pid and sleeps.
const fakeOrca = join(root, 'fake-orca.mjs')
writeFileSync(
  fakeOrca,
  `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'wait') {
  writeFileSync(process.env.FAKE_ORCA_PID_FILE, String(process.pid))
  setTimeout(() => console.log(JSON.stringify({ ok: true, result: { waited: true } })), 30_000)
} else {
  console.log(JSON.stringify({ ok: true, result: {} }))
}
`
)
chmodSync(fakeOrca, 0o755)
process.env.ORCHIMERA_ORCA_CLI = fakeOrca
process.env.ORCHIMERA_BROWSER_MCP_NO_STDIO = '1'
process.env.ORCA_WORKTREE_ID = 'wt-test'

const { createTools } = await import('../../plugins/orchimera-browser/mcp/tools.mjs')
const { createServer } = await import('../../plugins/orchimera-browser/mcp/server.mjs')
const { runOrca } = await import('../../plugins/orchimera-browser/mcp/orca-cli.mjs')
const { lazyProductionSites } = await import('../../plugins/orchimera-browser/mcp/built-in-guard.mjs')
const { createProductionSites, PRODUCTION_SITES_FILE } = await import('../../plugins/orchimera-browser/worker/chrome/production-sites.mjs')

let counter = 0
function noMarks() {
  const dir = join(root, `profile-${counter++}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PRODUCTION_SITES_FILE), JSON.stringify({ sites: [] }))
  return lazyProductionSites(() => createProductionSites({ env: { ORCA_USER_DATA_PATH: dir }, setIntervalFn: () => null }))
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function until(predicate, label = 'condition') {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > 2_000) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const cliError = (code, message) => Object.assign(new Error(message), { code })

/**
 * Fake CLI: `hold[command]` keeps that command pending until the test settles it; a held read that
 * gets a signal rejects on abort, as execFile does when it kills the child.
 */
function fakeCli({ hold = {}, page = {} } = {}) {
  const state = { url: 'https://shop.example.com/', refs: [{ ref: 'e1', role: 'button', name: '次へ' }], dialog: null, ...page }
  const calls = []
  const run = (args, timeoutMs, options) => {
    const call = { args, options }
    calls.push(call)
    const name = args[0] === 'tab' || args[0] === 'dialog' ? `${args[0]} ${args[1]}` : args[0] === 'get' ? `get ${args[args.indexOf('--what') + 1]}` : args[0]
    const respond = () => {
      if (args[0] === 'dialog') {
        state.dialog = null
        return { accepted: args[1] === 'accept' }
      }
      if (state.dialog && args[0] !== 'tab') {
        throw cliError('browser_dialog_open', `A JavaScript alert is open on this page: ${JSON.stringify(state.dialog)}. Answer it with \`orca dialog accept --page p1\` or \`orca dialog dismiss --page p1\`, then retry.`)
      }
      switch (args[0]) {
        case 'snapshot':
          return { browserPageId: 'p1', url: state.url, title: 'Shop', snapshot: '- button [ref=e1]', refs: state.refs }
        case 'get':
          return args.includes('url') ? { url: state.url } : args.includes('title') ? { title: 'Shop' } : { text: '次へ' }
        case 'eval':
          return { result: args.some((a) => a.includes('cc-number')) ? 'false' : 'null' }
        case 'tab':
          return { tabs: [{ browserPageId: 'p1', url: state.url, title: 'Shop' }] }
        default:
          return { ok: true }
      }
    }
    const held = hold[name]
    if (!held) return Promise.resolve().then(respond)
    call.release = held
    options?.signal?.addEventListener('abort', () => held.reject(Object.assign(new Error('killed'), { name: 'AbortError' })), { once: true })
    return held.promise.then((value) => (value === undefined ? respond() : value))
  }
  const sent = (name) => calls.filter((c) => c.args[0] === name || `${c.args[0]} ${c.args[1]}` === name)
  return { state, calls, run, sent, names: () => calls.map((c) => c.args.slice(0, 2).join(' ')) }
}

function fakeRelay(hold = {}) {
  const calls = []
  const ask = (method, params, timeoutMs, options) => {
    calls.push({ method, params, options })
    const held = hold[method]
    if (!held) return Promise.resolve(method === 'snapshot' ? { browserPageId: params.page, snapshot: '' } : { outcome: 'resumed' })
    options?.signal?.addEventListener('abort', () => held.reject(Object.assign(new Error('closed'), { code: 'request_cancelled' })), { once: true })
    return held.promise
  }
  return { calls, ask, methods: () => calls.map((c) => c.method) }
}

function harness({ cli = fakeCli(), relay = fakeRelay(), handoffTiming } = {}) {
  const messages = []
  const workerCalls = []
  const tools = createTools({
    runOrca: cli.run,
    askChrome: relay.ask,
    askWorker: async (request) => {
      workerCalls.push(request)
      return { ok: true, chrome: false }
    },
    worktreeArgs: () => [],
    productionSites: noMarks(),
    handoffTiming
  })
  const server = createServer({ tools, write: (message) => messages.push(message) })
  const send = (message) => server.handle(JSON.stringify({ jsonrpc: '2.0', ...message }))
  return {
    cli,
    relay,
    messages,
    workerCalls,
    server,
    call: (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } }),
    cancel: (requestId) => send({ method: 'notifications/cancelled', params: { requestId, reason: 'user stopped' } }),
    reply: (id) => messages.find((m) => m.id === id)
  }
}

// (a) -----------------------------------------------------------------------------------------
test('(a) a call cancelled before it started runs nothing and gets no reply', async () => {
  const h = harness()
  const done = h.call(1, 'click', { browserPageId: 'p1', element: 'e1' })
  await h.cancel(1)
  await done
  assert.equal(h.cli.calls.length, 0)
  assert.deepEqual(h.messages, [])
  assert.equal(h.server.running.size, 0)
})

// (b) -----------------------------------------------------------------------------------------
test('(b) a cancel during the click’s page check sends no click', async () => {
  const urlRead = deferred()
  const h = harness({ cli: fakeCli({ hold: { 'get url': urlRead } }) })
  const done = h.call(1, 'click', { browserPageId: 'p1', element: '#next' })
  await until(() => h.cli.sent('get').length === 1, 'the url probe')
  // The probe is a read: it got the signal, so its child is stopped on cancel.
  assert.ok(h.cli.calls[0].options?.signal)
  await h.cancel(1)
  urlRead.resolve()
  await done
  assert.deepEqual(h.cli.names(), ['get --what'])
  assert.equal(h.cli.sent('click').length, 0)
  assert.deepEqual(h.messages, [])
})

test('(b) a cancel while Enter’s submit button is read sends no keypress', async () => {
  const evalRead = deferred()
  const h = harness({ cli: fakeCli({ hold: { eval: evalRead } }) })
  const done = h.call(1, 'press', { browserPageId: 'p1', key: 'Enter' })
  await until(() => h.cli.sent('eval').length === 1, 'the submitter probe')
  await h.cancel(1)
  evalRead.resolve({ result: '検索' })
  await done
  assert.equal(h.cli.sent('keypress').length, 0)
  assert.deepEqual(h.messages, [])
})

test('(b) a cancel while a dialog answer is pending sends no retry', async () => {
  const answer = deferred()
  const h = harness({ cli: fakeCli({ hold: { 'dialog accept': answer }, page: { dialog: '保存しました' } }) })
  const done = h.call(1, 'snapshot', { browserPageId: 'p1' })
  await until(() => h.cli.sent('dialog accept').length === 1, 'the dialog answer')
  await h.cancel(1)
  answer.resolve()
  await done
  // One snapshot met the dialog; the retry after the answer was never sent.
  assert.equal(h.cli.sent('snapshot').length, 1)
  assert.deepEqual(h.messages, [])
})

test('(b) a cancel before a dialog is answered leaves the dialog alone', async () => {
  const click = deferred()
  const h = harness({ cli: fakeCli({ hold: { click } }) })
  await h.call(0, 'snapshot', { browserPageId: 'p1' })
  const done = h.call(1, 'click', { browserPageId: 'p1', element: 'e1' })
  await until(() => h.cli.sent('click').length === 1, 'the click')
  await h.cancel(1)
  h.cli.state.dialog = '確認しました'
  click.reject(cliError('browser_dialog_opened', `The page opened a JavaScript alert: "確認しました". The command may already have taken effect, so don't repeat it. Answer it with \`orca dialog accept --page p1\`.`))
  await done
  assert.equal(h.cli.sent('dialog accept').length, 0)
  assert.equal(h.cli.state.dialog, '確認しました')
  assert.equal(h.reply(1), undefined)
})

// (c) -----------------------------------------------------------------------------------------
test('(c) an action already sent is not stopped and not reported as cancelled: it just gets no reply', async () => {
  const click = deferred()
  const h = harness({ cli: fakeCli({ hold: { click } }) })
  await h.call(0, 'snapshot', { browserPageId: 'p1' })
  const done = h.call(1, 'click', { browserPageId: 'p1', element: 'e1' })
  await until(() => h.cli.sent('click').length === 1, 'the click')
  const sentClick = h.cli.sent('click')[0]
  // No signal: the action's CLI is never killed.
  assert.equal(sentClick.options, undefined)
  await h.cancel(1)
  let settled = false
  done.then(() => (settled = true))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(settled, false, 'the call still waits for the click it sent')
  click.resolve({ clicked: 'e1' })
  await done
  assert.equal(h.cli.sent('click').length, 1)
  assert.equal(h.reply(1), undefined)
})

// (d) -----------------------------------------------------------------------------------------
test('(d) a cancel after completion is ignored', async () => {
  const h = harness()
  await h.call(1, 'snapshot', { browserPageId: 'p1' })
  assert.ok(h.reply(1)?.result)
  await h.cancel(1)
  assert.equal(h.messages.length, 1)
  assert.equal(h.server.running.size, 0)
  // The finished id does not linger as cancelled for later calls.
  await h.call(2, 'snapshot', { browserPageId: 'p1' })
  assert.ok(h.reply(2)?.result)
})

// Waits -----------------------------------------------------------------------------------------
test('a wait stops at once on cancel', async () => {
  const wait = deferred()
  const h = harness({ cli: fakeCli({ hold: { wait } }) })
  const done = h.call(1, 'wait', { browserPageId: 'p1', text: 'done', timeoutMs: 60_000 })
  await until(() => h.cli.sent('wait').length === 1, 'the wait')
  const signal = h.cli.sent('wait')[0].options.signal
  await h.cancel(1)
  await done
  assert.equal(signal.aborted, true)
  assert.deepEqual(h.messages, [])
})

test('the real CLI runner stops only its own read child, by pid', async () => {
  const pidFile = join(root, 'wait.pid')
  process.env.FAKE_ORCA_PID_FILE = pidFile
  const controller = new AbortController()
  const started = Date.now()
  const pending = runOrca(['wait', '--text', 'never'], 60_000, { signal: controller.signal })
  await until(() => existsSync(pidFile), 'the child pid')
  const pid = Number(readFileSync(pidFile, 'utf8'))
  controller.abort()
  await assert.rejects(pending)
  assert.ok(Date.now() - started < 5_000)
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return error.code === 'ESRCH'
    }
  }, 'the child to exit')
})

test('a cancelled built-in handoff stops waiting and sends no handoff-end', async () => {
  const h = harness({ handoffTiming: { pollMs: 5, settleMs: 20, waitMs: 5_000 } })
  const done = h.call(1, 'handoff', { browserPageId: 'p1', reason: 'ログインしてください' })
  await until(() => h.cli.sent('tab list').length >= 2, 'polling')
  await h.cancel(1)
  await done
  assert.deepEqual(h.workerCalls.map((r) => r.op), ['handoff'])
  assert.deepEqual(h.messages, [])
  // No new lock: the agent can act on the page again.
  await h.call(2, 'snapshot', { browserPageId: 'p1' })
  assert.ok(h.reply(2)?.result)
  assert.deepEqual(h.workerCalls.map((r) => r.op), ['handoff'])
})

// Chrome route ----------------------------------------------------------------------------------
test('Chrome: a cancel while the tab is being claimed sends no click', async () => {
  const claim = deferred()
  const h = harness({ relay: fakeRelay({ claim }) })
  const done = h.call(1, 'click', { browserPageId: 'chrome:p:7', element: 'e1' })
  await until(() => h.relay.calls.length === 1, 'the claim')
  await h.cancel(1)
  claim.resolve({})
  await done
  assert.deepEqual(h.relay.methods(), ['claim'])
  assert.deepEqual(h.messages, [])
})

test('Chrome: a cancelled snapshot or handoff stops waiting and leaves the worker as it is', async () => {
  for (const method of ['snapshot', 'handoff']) {
    const held = deferred()
    const h = harness({ relay: fakeRelay({ [method]: held }) })
    // Claimed first, so only the method under test is pending.
    await h.call(0, 'scroll', { browserPageId: 'chrome:p:8', direction: 'down' })
    const done = h.call(1, method, { browserPageId: 'chrome:p:8', reason: '確認してください' })
    await until(() => h.relay.methods().includes(method), method)
    await h.cancel(1)
    await done
    assert.equal(h.relay.calls.at(-1).options.signal.aborted, true)
    assert.deepEqual(h.relay.methods(), ['claim', 'scroll', method])
    assert.deepEqual(h.workerCalls, [])
    assert.equal(h.reply(1), undefined)
  }
})

test('Chrome: an action already sent to the relay is not stopped', async () => {
  const click = deferred()
  const h = harness({ relay: fakeRelay({ click }) })
  await h.call(0, 'scroll', { browserPageId: 'chrome:p:9', direction: 'down' })
  const done = h.call(1, 'click', { browserPageId: 'chrome:p:9', element: 'e1' })
  await until(() => h.relay.methods().includes('click'), 'the click')
  assert.equal(h.relay.calls.at(-1).options, undefined)
  await h.cancel(1)
  click.resolve({ clicked: 'e1' })
  await done
  assert.equal(h.reply(1), undefined)
})

// Independence ----------------------------------------------------------------------------------
test('two concurrent requests are cancelled independently', async () => {
  const wait = deferred()
  const click = deferred()
  const h = harness({ cli: fakeCli({ hold: { wait, click } }) })
  await h.call(0, 'snapshot', { browserPageId: 'p1' })
  const waiting = h.call(1, 'wait', { browserPageId: 'p1', text: 'done' })
  const clicking = h.call(2, 'click', { browserPageId: 'p1', element: 'e1' })
  await until(() => h.cli.sent('wait').length === 1 && h.cli.sent('click').length === 1, 'both commands')
  await h.cancel(1)
  await waiting
  assert.equal(h.cli.sent('click')[0].options, undefined)
  click.resolve({ clicked: 'e1' })
  await clicking
  assert.equal(h.reply(1), undefined)
  assert.match(h.reply(2).result.content[0].text, /Clicked e1/)
})

test('a cancel for an unknown id, or the same id as another type, touches nothing', async () => {
  const wait = deferred()
  const h = harness({ cli: fakeCli({ hold: { wait } }) })
  const waiting = h.call(1, 'wait', { browserPageId: 'p1', text: 'done' })
  await until(() => h.cli.sent('wait').length === 1, 'the wait')
  await h.cancel(99)
  await h.cancel('1')
  await h.server.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }))
  assert.equal(h.cli.sent('wait')[0].options.signal.aborted, false)
  wait.resolve({ waited: true })
  await waiting
  assert.ok(h.reply(1)?.result)
})

// Unchanged behaviour ---------------------------------------------------------------------------
test('without a cancel, calls work and the irreversible-action stop still holds', async () => {
  const h = harness({ cli: fakeCli({ page: { refs: [{ ref: 'e3', role: 'button', name: '注文を確定する' }] } }) })
  await h.call(1, 'snapshot', { browserPageId: 'p1' })
  await h.call(2, 'click', { browserPageId: 'p1', element: 'e3' })
  assert.equal(h.reply(2).result.isError, true)
  assert.match(h.reply(2).result.content[0].text, /取り消せません/)
  assert.equal(h.cli.sent('click').length, 0)
  await h.call(3, 'click', { browserPageId: 'p1', element: 'e3', approval: '本人「注文を確定して」' })
  assert.match(h.reply(3).result.content[0].text, /本人の承認で実行しました/)
  assert.equal(h.cli.sent('click').length, 1)
})
