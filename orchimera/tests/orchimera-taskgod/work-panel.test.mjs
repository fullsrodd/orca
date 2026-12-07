// The「このワークスペースの仕事」panel (read-only): the worker's `work.read` over a made-up TaskGod on
// 127.0.0.1 (tests/fixtures/dot-cases/taskgod-ledger-stub.mjs) and the panel's own inline script run
// in a vm with a fake DOM and a fake panel bridge (plugin.request → orca.panels.handle, as the host
// routes it). Nothing reads the owner's TaskGod, Orca or files; no notice is shown.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import vm from 'node:vm'
import { createTaskGodClient } from '../../plugins/orchimera-taskgod/worker/taskgod-client.mjs'
import {
  WORK_PANEL_REQUEST,
  WORK_PANEL_SCOPE,
  registerWorkPanel,
  workspaceNativeIdOf
} from '../../plugins/orchimera-taskgod/worker/work-panel.mjs'
import { HOSTILE_TITLE, startLedgerStub } from '../fixtures/dot-cases/taskgod-ledger-stub.mjs'

const PLUGIN = new URL('../../plugins/orchimera-taskgod/', import.meta.url)
const TOKEN = 'fake-ledger-token-7f3a9c'
const WORKSPACE = { workspaceId: 'repo1::/made/up/ws', branch: 'feature/架空', displayName: '架空のワークスペース', terminals: [] }
const NATIVE_ID = 'workspace:inst-made-up-1'
/** The host's limit on one panel answer (plugin-panel-bridge-protocol.js PLUGIN_PANEL_RESULT_MAX_BYTES). */
const RESULT_MAX_BYTES = 1024 * 1024

/** A fake worker host: storage/secrets in memory, the focused workspace, and the panel handlers. */
function fakeWorker({ context = WORKSPACE, importConnection } = {}) {
  const storage = new Map()
  const handlers = new Map()
  const calls = []
  const orca = {
    log: () => {},
    host: {
      call: async (method, params = {}) => {
        calls.push(method)
        if (method === 'storage.get') return { value: storage.get(params.key) ?? null }
        if (method === 'storage.set') return void storage.set(params.key, params.value)
        if (method === 'secrets.get') return { value: null }
        if (method === 'secrets.set') return {}
        if (method === 'workspace.readContext') {
          if (context instanceof Error) throw context
          return context
        }
        throw new Error(`fake host: ${method} is not provided`)
      }
    },
    panels: { handle: (name, fn) => handlers.set(name, fn), post: () => {} }
  }
  const client = createTaskGodClient(orca, { importConnection })
  const nativeIds = []
  const reader = registerWorkPanel(orca, client, {
    nativeIdOf: async (id) => {
      nativeIds.push(id)
      if (id !== WORKSPACE.workspaceId) throw new Error(`この workspace（${id}）を Orca の一覧で見つけられません`)
      return NATIVE_ID
    }
  })
  /** What the host does for a panel's plugin.request: run the handler, pass the answer as JSON. */
  const request = async (name, input) => {
    const handler = handlers.get(name)
    if (!handler) throw Object.assign(new Error(`no panel handler named ${name}`), { code: 'unknown_method' })
    const output = await handler(input ?? null, { panel: { id: 'panel-1', surface: 'panel', contributionId: 'work' } })
    const wire = JSON.stringify(output)
    assert.ok(Buffer.byteLength(wire) < RESULT_MAX_BYTES, 'the answer fits the host limit')
    return JSON.parse(wire)
  }
  return { orca, client, reader, handlers, calls, request, nativeIds }
}

const connectTo = (api) => () => ({ api, web: 'https://example.invalid', token: TOKEN })

async function withStub(mode, fn) {
  const stub = await startLedgerStub({ token: TOKEN, mode })
  try {
    return await fn(stub)
  } finally {
    await stub.close()
  }
}

async function closedPort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return `http://127.0.0.1:${port}`
}

function assertNoToken(value) {
  assert.ok(!JSON.stringify(value).includes(TOKEN), 'the token is not in what the panel gets')
}

// ---------- worker: what the panel receives ----------

test('bound: name, state, open asks and the nearest dates of this work; read from /context and /overview with the workspace nativeId', async () => {
  await withStub('bound', async (stub) => {
    const w = fakeWorker({ importConnection: connectTo(stub.api) })
    const vm = await w.request(WORK_PANEL_REQUEST)
    assert.equal(vm.kind, 'bound')
    assert.equal(vm.scope, WORK_PANEL_SCOPE)
    assert.equal(vm.sessionScope, 'unsupported')
    assert.deepEqual(vm.workspace, { name: '架空のワークスペース', branch: 'feature/架空' })
    // Strings come through as they are (the panel draws them as text, never as HTML).
    assert.equal(vm.work.title, HOSTILE_TITLE)
    assert.equal(vm.work.state, '進行中')
    assert.deepEqual(vm.work.asks.map((a) => a.question), ['架空の確認 <script>alert(1)</script>', '子の仕事の確認（架空）'])
    assert.deepEqual(vm.work.asks[0].options, ['はい', 'いいえ'])
    // Dates of this work and its open children only; the done child and an unrelated work are left out.
    assert.deepEqual(vm.work.upcoming.map((u) => [u.kind, u.title]), [
      ['開始予定', HOSTILE_TITLE],
      ['期限', '子の仕事（架空）'],
      ['期限', HOSTILE_TITLE]
    ])
    assert.deepEqual(vm.work.related, [{ title: '同じワークスペースの別の仕事', state: '未着手' }])
    assert.equal(vm.work.runs[0].state, '実行中')
    assert.equal(vm.work.overview.kind, 'ok')
    assert.deepEqual(stub.requests.map((r) => [r.method, r.path]), [['GET', '/api/ledger/context'], ['GET', '/api/ledger/overview']])
    assert.deepEqual(stub.requests[0].query, { platform: 'orchimera', native_id: NATIVE_ID })
    assert.deepEqual(w.nativeIds, [WORKSPACE.workspaceId])
    assertNoToken(vm)
  })
})

test('unbound: says the workspace is not tied to any work (not an empty list), and does not read /overview', async () => {
  await withStub('unbound', async (stub) => {
    const w = fakeWorker({ importConnection: connectTo(stub.api) })
    const vm = await w.request(WORK_PANEL_REQUEST)
    assert.equal(vm.kind, 'unbound')
    assert.equal(vm.work, undefined)
    assert.match(vm.reason, /まだ台帳のどの仕事にも結び付いていません/)
    assert.deepEqual(stub.requests.map((r) => r.path), ['/api/ledger/context'])
    assertNoToken(vm)
  })
})

test('unconfigured: no connection anywhere → the reason, and nothing is fetched', async () => {
  await withStub('bound', async (stub) => {
    const w = fakeWorker({ importConnection: () => null })
    const vm = await w.request(WORK_PANEL_REQUEST)
    assert.equal(vm.kind, 'unconfigured')
    assert.match(vm.reason, /TaskGod の接続が未設定です/)
    assert.equal(stub.requests.length, 0)
  })
})

test('unreachable: TaskGod does not answer → kind unreachable with the reason', async () => {
  const w = fakeWorker({ importConnection: connectTo(await closedPort()) })
  const vm = await w.request(WORK_PANEL_REQUEST)
  assert.equal(vm.kind, 'unreachable')
  assert.equal(vm.code, 'taskgod_unreachable')
  assert.match(vm.reason, /TaskGod に接続できません/)
  assertNoToken(vm)
})

/** The token in the forms an error body might carry it. */
const TOKEN_FORMS = [
  ['raw', TOKEN],
  ['url-encoded', encodeURIComponent(`Bearer ${TOKEN}`)],
  ['upper case', TOKEN.toUpperCase()],
  ['base64', Buffer.from(TOKEN).toString('base64')],
  ['part', TOKEN.slice(5, 17)]
]
const ERROR_MARK = 'stub-error-text-9d2e'

/** Nothing of the error body reaches the panel: neither the token in any form nor the text around it. */
function assertNoErrorText(value, form) {
  const wire = JSON.stringify(value)
  assert.ok(!wire.includes(form), `the token form is not passed on: ${form}`)
  assert.ok(!wire.includes(ERROR_MARK), 'no error text is passed on')
  assert.ok(!wire.includes(TOKEN.slice(5, 17)), 'no part of the token is passed on')
}

test('failed: HTTP 500 → a fixed reason and the code taskgod_http_500, no error text whatever form the token takes', async () => {
  await withStub('http500', async (stub) => {
    for (const [name, form] of TOKEN_FORMS) {
      stub.setErrorBody(`${ERROR_MARK} ${form}`)
      const w = fakeWorker({ importConnection: connectTo(stub.api) })
      const vm = await w.request(WORK_PANEL_REQUEST)
      assert.equal(vm.kind, 'failed', name)
      assert.equal(vm.code, 'taskgod_http_500', name)
      assert.match(vm.reason, /HTTP 500/, name)
      assertNoErrorText(vm, form)
    }
  })
})

test('overview error: the same, on the overview part (code taskgod_http_503), whatever form the token takes', async () => {
  await withStub('overview500', async (stub) => {
    for (const [name, form] of TOKEN_FORMS) {
      stub.setErrorBody(`${ERROR_MARK} ${form}`)
      const w = fakeWorker({ importConnection: connectTo(stub.api) })
      const vm = await w.request(WORK_PANEL_REQUEST)
      assert.equal(vm.kind, 'bound', name)
      assert.equal(vm.work.overview.kind, 'failed', name)
      assert.equal(vm.work.overview.code, 'taskgod_http_503', name)
      assertNoErrorText(vm, form)
    }
  })
})

test('a code in a TaskGod answer body is not trusted (an HTTP error claiming "unconfigured" stays an HTTP error)', async () => {
  await withStub('overview500', async (stub) => {
    stub.setErrorBody('unconfigured')
    const vm = await fakeWorker({ importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
    assert.equal(vm.work.overview.kind, 'failed')
    assert.equal(vm.work.overview.code, 'taskgod_http_503')
  })
})

test('failed: 401 → says the token is invalid', async () => {
  await withStub('unauthorized', async (stub) => {
    const w = fakeWorker({ importConnection: connectTo(stub.api) })
    const vm = await w.request(WORK_PANEL_REQUEST)
    assert.equal(vm.kind, 'failed')
    assert.equal(vm.code, 'taskgod_http_401')
    assert.match(vm.reason, /トークンが無効です/)
    assertNoToken(vm)
  })
})

test('invalid: an answer of the wrong shape is not shown, and says so', async () => {
  await withStub('invalid', async (stub) => {
    const w = fakeWorker({ importConnection: connectTo(stub.api) })
    const vm = await w.request(WORK_PANEL_REQUEST)
    assert.equal(vm.kind, 'invalid')
    assert.match(vm.reason, /応答の形が想定と違います/)
    assert.equal(vm.work, undefined)
  })
})

test('overview failing or malformed keeps the work shown and says the overview part could not be read', async () => {
  for (const [mode, kind] of [['overview500', 'failed'], ['overviewInvalid', 'invalid']]) {
    await withStub(mode, async (stub) => {
      const w = fakeWorker({ importConnection: connectTo(stub.api) })
      const vm = await w.request(WORK_PANEL_REQUEST)
      assert.equal(vm.kind, 'bound', mode)
      assert.equal(vm.work.overview.kind, kind, mode)
      assert.ok(vm.work.overview.reason, mode)
      // Only the work's own ask and dates remain.
      assert.deepEqual(vm.work.asks.map((a) => a.question), ['架空の確認 <script>alert(1)</script>'], mode)
      assertNoToken(vm)
    })
  }
})

test('matchedBy is an allow-list (binding only); kind and state lookups answer only their own keys', async () => {
  await withStub('custom', async (stub) => {
    const item = { id: 'w1', kind: 'work', title: '架空', state: 'active', executions: [{ state: 'constructor' }] }
    for (const matchedBy of ['item', 'session', 'constructor', '__proto__', 'Binding']) {
      stub.setContextBody({ kind: 'LedgerContext', matchedBy, focusItemId: 'w1', boundItemIds: ['w1'], items: [item] })
      const vm = await fakeWorker({ importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
      assert.equal(vm.kind, 'unbound', matchedBy)
      assert.equal(vm.work, undefined, matchedBy)
    }
    for (const state of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      stub.setContextBody({ kind: 'LedgerContext', matchedBy: 'binding', focusItemId: 'w1', boundItemIds: ['w1'], items: [{ ...item, state }] })
      const vm = await fakeWorker({ importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
      assert.equal(vm.kind, 'bound', state)
      assert.equal(vm.work.state, state, `${state} is shown as the raw text, not a prototype member`)
      assert.equal(vm.work.runs[0].state, '状態不明', state)
    }
  })
})

test('no focused workspace, or the host cannot say → the reason, nothing fetched', async () => {
  await withStub('bound', async (stub) => {
    const none = await fakeWorker({ context: null, importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
    assert.equal(none.kind, 'noWorkspace')
    const broken = await fakeWorker({ context: new Error('host down'), importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
    assert.equal(broken.kind, 'failed')
    assert.match(broken.reason, /今のワークスペースを Orca から読めません/)
    assert.ok(!broken.reason.includes('host down'), 'no error text')
    const unknown = await fakeWorker({ context: { ...WORKSPACE, workspaceId: 'repo1::/elsewhere' }, importConnection: connectTo(stub.api) }).request(WORK_PANEL_REQUEST)
    assert.equal(unknown.kind, 'failed')
    assert.match(unknown.reason, /台帳上の名前を求められません/)
    assert.ok(!unknown.reason.includes('elsewhere'), 'no error text')
    assert.equal(stub.requests.length, 0)
  })
})

test('nothing is read until a panel asks; concurrent asks share one read; the panel input is ignored', async () => {
  await withStub('bound', async (stub) => {
    const w = fakeWorker({ importConnection: connectTo(stub.api) })
    assert.deepEqual([...w.handlers.keys()], [WORK_PANEL_REQUEST])
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(stub.requests.length, 0)
    assert.ok(!w.calls.includes('workspace.readContext'))
    const [a, b] = await Promise.all([w.request(WORK_PANEL_REQUEST, { nativeId: 'workspace:other' }), w.request(WORK_PANEL_REQUEST)])
    assert.equal(a.kind, 'bound')
    assert.deepEqual(a, b)
    assert.deepEqual(stub.requests.map((r) => r.path), ['/api/ledger/context', '/api/ledger/overview'])
    assert.equal(stub.requests[0].query.native_id, NATIVE_ID)
    // Only GET: nothing is written to the ledger.
    assert.ok(stub.requests.every((r) => r.method === 'GET'))
  })
})

test('a host without panels gets nothing registered (older Orca, the fake hosts of other tests)', () => {
  assert.equal(registerWorkPanel({ host: { call: async () => ({}) } }, {}), null)
})

test('workspaceNativeIdOf: the instanceId of the listed worktree, as the ledger socket does', async () => {
  const run = async () => ({ worktrees: [{ id: 'repo1::/a', instanceId: 'i-1' }, { id: 'repo1::/b' }] })
  assert.equal(await workspaceNativeIdOf('repo1::/a', run), 'workspace:i-1')
  await assert.rejects(workspaceNativeIdOf('repo1::/b', run), /見つけられません/)
})

// ---------- the panel page ----------

const HTML = readFileSync(new URL('panel/work.html', PLUGIN), 'utf8')

/** A minimal DOM: text only through textContent; any HTML parsing entry point throws and is recorded. */
function fakeDom() {
  const htmlWrites = []
  const created = []
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase()
      this.children = []
      this.ownText = ''
      this.attributes = {}
      this.listeners = {}
      this.className = ''
      this.type = ''
    }
    set textContent(value) {
      this.ownText = String(value)
      this.children = []
    }
    get textContent() {
      return this.ownText + this.children.map((child) => child.textContent).join('')
    }
    set innerHTML(value) {
      htmlWrites.push(value)
      throw new Error('innerHTML is not allowed')
    }
    set outerHTML(value) {
      htmlWrites.push(value)
      throw new Error('outerHTML is not allowed')
    }
    insertAdjacentHTML(_where, value) {
      htmlWrites.push(value)
      throw new Error('insertAdjacentHTML is not allowed')
    }
    appendChild(child) {
      this.children.push(child)
      return child
    }
    replaceChildren(...children) {
      this.ownText = ''
      this.children = children
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value)
    }
    addEventListener(type, fn) {
      ;(this.listeners[type] ??= []).push(fn)
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this)
      for (const child of this.children) child.findAll(predicate, out)
      return out
    }
  }
  const root = new Element('div')
  const document = {
    createElement: (tag) => {
      const node = new Element(tag)
      created.push(node)
      return node
    },
    getElementById: (id) => (id === 'work-root' ? root : null),
    write: (value) => {
      htmlWrites.push(value)
      throw new Error('document.write is not allowed')
    }
  }
  return { document, root, htmlWrites, created }
}

/** Runs the panel's inline script with window.orca bridged to the worker's handlers. */
function mountPanel(worker) {
  const scripts = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.equal(scripts.length, 1, 'one inline script (the panel CSP allows inline scripts only)')
  const dom = fakeDom()
  const listeners = new Map()
  const requests = []
  const timers = []
  const orca = {
    plugin: {
      request: (name, input, options) => {
        requests.push({ name, input, options })
        return worker.request(name, input)
      },
      on: () => ({ dispose() {} })
    },
    on: (name, fn) => {
      listeners.set(name, fn)
      return { dispose() {} }
    }
  }
  const sandbox = {
    document: dom.document,
    setTimeout: (fn) => {
      timers.push(fn)
      return timers.length
    },
    clearTimeout: (id) => {
      timers[id - 1] = null
    },
    console
  }
  sandbox.window = sandbox
  sandbox.orca = orca
  vm.createContext(sandbox)
  vm.runInContext(scripts[0][1], sandbox)
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      const loading = dom.root.textContent.includes('読み込んでいます')
      if (!loading && requests.length) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('the panel did not settle')
  }
  const flushTimers = () => timers.splice(0).forEach((fn) => fn && fn())
  return { ...dom, sandbox, requests, listeners, settled, flushTimers }
}

test('panel: bound work drawn as text; <script> and <img onerror> in TaskGod strings never become elements', async () => {
  await withStub('bound', async (stub) => {
    const panel = mountPanel(fakeWorker({ importConnection: connectTo(stub.api) }))
    await panel.settled()
    const text = panel.root.textContent
    assert.ok(text.includes(`対象: ${WORK_PANEL_SCOPE}`))
    assert.ok(text.includes('ワークスペース: 架空のワークスペース（feature/架空）'))
    const heading = panel.root.findAll((n) => n.tagName === 'H2')
    assert.equal(heading.length, 1)
    assert.equal(heading[0].ownText, HOSTILE_TITLE)
    assert.ok(text.includes('架空の確認 <script>alert(1)</script>'))
    assert.ok(text.includes('確認待ち（2）'))
    assert.ok(text.includes('選択肢: はい / いいえ'))
    assert.ok(text.includes('このパネルは読むだけで、何も送りません'))
    // Only the tags the panel itself makes; nothing from TaskGod was parsed.
    const tags = new Set(panel.created.map((n) => n.tagName))
    assert.ok(!tags.has('SCRIPT') && !tags.has('IMG') && !tags.has('IFRAME'), [...tags].join(','))
    assert.deepEqual(panel.htmlWrites, [])
    assert.equal(panel.sandbox.__pwned, undefined)
    // No button sends anything: the only button re-reads.
    const buttons = panel.root.findAll((n) => n.tagName === 'BUTTON')
    assert.deepEqual(buttons.map((b) => b.ownText), ['再読み込み'])
    assertNoToken(panel.root.textContent)
  })
})

test('panel: unbound and failure are distinct notices with reasons, never an empty list', async () => {
  for (const [mode, kind, words, role] of [
    ['unbound', 'unbound', 'このワークスペースは仕事に結び付いていません', 'status'],
    ['http500', 'failed', '読み取りに失敗しました', 'alert'],
    ['invalid', 'invalid', 'TaskGod の応答が不正です', 'alert']
  ]) {
    await withStub(mode, async (stub) => {
      const panel = mountPanel(fakeWorker({ importConnection: connectTo(stub.api) }))
      await panel.settled()
      const notice = panel.root.findAll((n) => n.attributes['data-kind'] !== undefined)
      assert.equal(notice.length, 1, mode)
      assert.equal(notice[0].attributes['data-kind'], kind, mode)
      assert.equal(notice[0].attributes.role, role, mode)
      assert.ok(notice[0].textContent.includes(words), mode)
      assert.ok(notice[0].textContent.length > words.length + 5, `${mode}: a reason is shown`)
      assert.ok(!panel.root.textContent.includes('確認待ち（0）'), mode)
      assert.equal(panel.root.findAll((n) => n.tagName === 'UL').length, 0, mode)
      assert.ok(panel.root.textContent.includes('セッションごとの仕事は未対応'), mode)
      assertNoToken(panel.root.textContent)
    })
  }
})

test('panel: a worker that cannot be reached is shown as such, with the code only (no error text)', async () => {
  const panel = mountPanel({ request: async () => Promise.reject(Object.assign(new Error(`worker crashed ${TOKEN}`), { code: 'unavailable' })) })
  await panel.settled()
  const notice = panel.root.findAll((n) => n.attributes['data-kind'] === 'panelError')
  assert.equal(notice.length, 1)
  assert.ok(notice[0].textContent.includes('worker から答えを受け取れませんでした'))
  assert.equal(notice[0].findAll((n) => n.attributes['data-code'] !== undefined)[0].attributes['data-code'], 'unavailable')
  assert.ok(!panel.root.textContent.includes('worker crashed'))
  assertNoToken(panel.root.textContent)
})

test('panel: a kind like constructor / __proto__ / toString is not a kind (invalid notice)', async () => {
  for (const kind of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const panel = mountPanel({ request: async () => ({ kind, reason: 'x' }) })
    await panel.settled()
    const notices = panel.root.findAll((n) => n.attributes['data-kind'] !== undefined)
    assert.deepEqual(notices.map((n) => n.attributes['data-kind']), ['invalid'], kind)
  }
  // The same for the overview part of a bound work.
  const panel = mountPanel({ request: async () => ({ kind: 'bound', work: { title: 't', state: 's', asks: [], upcoming: [], overview: { kind: 'constructor', reason: 'r' } } }) })
  await panel.settled()
  assert.deepEqual(panel.root.findAll((n) => n.attributes['data-kind'] !== undefined).map((n) => n.attributes['data-kind']), ['failed'])
})

test('panel: a throw while drawing → an error with its reason, loading cleared, reload and workspace.changed still work, no unhandled rejection', async () => {
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const throwing = { kind: 'bound', work: { title: 't', state: 's', asks: [null], upcoming: [] } }
    let answer = throwing
    const panel = mountPanel({ request: async () => answer })
    await panel.settled()
    const notice = panel.root.findAll((n) => n.attributes['data-kind'] === 'panelError')
    assert.equal(notice.length, 1)
    assert.ok(notice[0].textContent.includes('表示の途中で例外が出た'))
    assert.equal(notice[0].findAll((n) => n.attributes['data-code'] !== undefined)[0].attributes['data-code'], 'render_failed')
    assert.ok(!panel.root.textContent.includes('読み込んでいます'))
    // The button re-reads, and a good answer is drawn.
    answer = { kind: 'unbound', code: 'unbound', reason: '結び付きなし（架空）' }
    panel.root.findAll((n) => n.tagName === 'BUTTON')[0].listeners.click[0]()
    await panel.settled()
    assert.equal(panel.requests.length, 2)
    assert.deepEqual(panel.root.findAll((n) => n.attributes['data-kind'] !== undefined).map((n) => n.attributes['data-kind']), ['unbound'])
    // A throw again, then workspace.changed still reads.
    answer = throwing
    panel.root.findAll((n) => n.tagName === 'BUTTON')[0].listeners.click[0]()
    await panel.settled()
    assert.equal(panel.requests.length, 3)
    answer = { kind: 'noWorkspace', code: 'no_workspace', reason: '架空' }
    panel.listeners.get('workspace.changed')({})
    panel.flushTimers()
    await panel.settled()
    assert.equal(panel.requests.length, 4)
    assert.deepEqual(panel.root.findAll((n) => n.attributes['data-kind'] !== undefined).map((n) => n.attributes['data-kind']), ['noWorkspace'])
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('panel: a malformed worker answer is not drawn as an empty work', async () => {
  const panel = mountPanel({ request: async () => ({ kind: 'bound' }) })
  await panel.settled()
  assert.equal(panel.root.findAll((n) => n.attributes['data-kind'] === 'invalid').length, 1)
})

test('panel: reads once when opened, again only on workspace.changed (debounced) or the button; no polling', async () => {
  await withStub('bound', async (stub) => {
    const panel = mountPanel(fakeWorker({ importConnection: connectTo(stub.api) }))
    await panel.settled()
    assert.equal(panel.requests.length, 1)
    assert.equal(panel.requests[0].name, WORK_PANEL_REQUEST)
    assert.equal(panel.requests[0].input, undefined)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(panel.requests.length, 1)
    assert.equal(stub.requests.length, 2)
    // Three changes in a row → one read after the debounce.
    const changed = panel.listeners.get('workspace.changed')
    changed({}); changed({}); changed({})
    panel.flushTimers()
    await panel.settled()
    assert.equal(panel.requests.length, 2)
    const [button] = panel.root.findAll((n) => n.tagName === 'BUTTON')
    button.listeners.click[0]()
    await panel.settled()
    assert.equal(panel.requests.length, 3)
    assert.equal(stub.requests.length, 6)
  })
})

test('panel page: no HTML-parsing API, no remote resource, no embedded viewer', () => {
  const script = HTML.match(/<script>([\s\S]*?)<\/script>/)[1]
  for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'DOMParser', 'createContextualFragment']) {
    assert.ok(!script.includes(banned), banned)
  }
  assert.ok(!/<iframe|<script\s+src|<link|https?:\/\//i.test(HTML.replace(/<!--[\s\S]*?-->/g, '')), 'nothing remote, no iframe')
  assert.ok(!HTML.includes('viewer.html'))
})

// ---------- manifest and wiring ----------

test('template: the right-sidebar panel, no new capability; the worker registers its request', () => {
  const manifest = JSON.parse(readFileSync(new URL('orca-plugin.template.json', PLUGIN), 'utf8'))
  assert.deepEqual(manifest.contributes.panels, [{ id: 'work', title: 'このワークスペースの仕事', icon: 'layers', entry: 'panel/work.html' }])
  assert.equal(manifest.execution, 'trusted-worker')
  assert.deepEqual(manifest.capabilities.map((c) => c.kind), [
    'storage:own',
    'secrets:own',
    'notifications:show',
    'agent:read',
    'agent:launch',
    'workspace:read',
    'workspace:write'
  ])
  const main = readFileSync(new URL('worker/main.mjs', PLUGIN), 'utf8')
  assert.match(main, /import \{ registerWorkPanel \} from '\.\/work-panel\.mjs'/)
  assert.match(main, /registerWorkPanel\(orca, client\)/)
})
