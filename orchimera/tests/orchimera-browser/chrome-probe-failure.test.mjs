// Chrome route: when a read the decision needs fails (the clicked element's text, the payment-form
// check, the Enter submit button), the action stops (approval runs it), as on the built-in route.
// Reads that succeed with nothing still pass, and the built-in route is unchanged.
// Fake probes, a fake relay service and a fake CLI only; no Chrome, worker or Orca.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { IrreversibleGate } from '../../plugins/orchimera-browser/worker/chrome/guard.mjs'
import { ChromeCommands } from '../../plugins/orchimera-browser/worker/chrome/commands.mjs'
import { createTools } from '../../plugins/orchimera-browser/mcp/tools.mjs'
import { lazyProductionSites } from '../../plugins/orchimera-browser/mcp/built-in-guard.mjs'
import { createProductionSites, PRODUCTION_SITES_FILE } from '../../plugins/orchimera-browser/worker/chrome/production-sites.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'chrome-probe-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

const sites = Object.assign(() => [], { unsafe: () => false })
const failure = () => Object.assign(new Error('Runtime.evaluate failed'), { code: 'browser_error' })

/** A Chrome-route probe: { text, payment, submitter } are values, or Errors to throw. */
function chromeProbe({ text = '', payment = false, submitter = null } = {}, reads = []) {
  const value = (v) => (v instanceof Error ? Promise.reject(v) : Promise.resolve(v))
  return {
    failClosed: true,
    url: () => 'https://shop.example.com/',
    selectorText: (element) => (reads.push(['text', element]), value(text)),
    evaluate: (expression) => (reads.push(['eval', expression.includes('cc-number') ? 'payment' : 'submitter']), value(expression.includes('cc-number') ? payment : submitter))
  }
}

function gate() {
  const approvals = []
  const g = new IrreversibleGate(sites, (id, approved) => approvals.push({ id, ...approved }))
  return { g, approvals }
}

const stops = (what) => (error) => {
  assert.equal(error.code, 'browser_confirmation_required')
  assert.match(error.message, /ページの読み取りに失敗したため、取り消せない操作.*判定できず止めました/)
  assert.match(error.message, new RegExp(`（${what}: `))
  assert.match(error.message, /handoff/)
  assert.match(error.message, /approval/)
  return true
}

test('the Chrome route’s probe asks to stop on failed reads', () => {
  const commands = new ChromeCommands({ service: { subscribe() {}, getPage: () => ({ url: 'https://shop.example.com/' }) }, productionSites: sites })
  const probe = commands.probe('chrome:p:1', async () => ({}))
  assert.equal(probe.failClosed, true)
  assert.equal(probe.url(), 'https://shop.example.com/')
})

test('Chrome: an unreadable element text stops the click; approval runs it once with a notice', async () => {
  const { g, approvals } = gate()
  const reads = []
  await assert.rejects(g.checkClick('c', '#buy', chromeProbe({ text: failure() }, reads), undefined), stops('押す対象の文言'))
  // Nothing more is read once the text is unknown.
  assert.deepEqual(reads, [['text', '#buy']])
  const note = await g.checkClick('c', '#buy', chromeProbe({ text: failure() }), '本人「そのボタンを押して」')
  assert.equal(note, '本人の承認で実行しました（判定できない操作: 「#buy」）: 本人「そのボタンを押して」')
  assert.deepEqual(approvals.map((a) => [a.id, a.match.label, a.approval]), [['c', '#buy', '本人「そのボタンを押して」']])
  // A short approval does not count.
  await assert.rejects(g.checkClick('c', '#buy', chromeProbe({ text: failure() }), 'ok'), stops('押す対象の文言'))
})

test('Chrome: a failed payment-form check stops a pressable element', async () => {
  const { g } = gate()
  await assert.rejects(g.checkClick('c', '#next', chromeProbe({ text: '次へ', payment: failure() }), undefined), stops('支払いフォームの有無'))
  // A ref that is not pressable (a text box) is not checked for a payment form, as before.
  g.rememberSnapshot('c', { e2: { role: 'textbox', name: '' } }, '', 'https://shop.example.com/')
  const reads = []
  assert.equal(await g.checkClick('c', 'e2', chromeProbe({ payment: failure() }, reads), undefined), null)
  assert.deepEqual(reads, [])
  assert.match(await g.checkClick('c', '#next', chromeProbe({ text: '次へ', payment: failure() }), '本人「次へ進んで」'), /判定できない操作: 「#next」/)
})

test('Chrome: an unreadable submit button stops every Enter variant; approval runs it', async () => {
  for (const key of ['Enter', 'Control+Enter', 'NumpadEnter']) {
    const { g } = gate()
    await assert.rejects(g.checkEnter('c', key, chromeProbe({ submitter: failure() }), undefined), stops('フォームの送信ボタンの文言'), key)
    assert.ok((await g.checkEnter('c', key, chromeProbe({ submitter: failure() }), '本人「送信して」と依頼')).includes(`判定できない操作: 「${key}」`), key)
  }
  // Other keys read nothing and pass.
  const reads = []
  assert.equal(await gate().g.checkEnter('c', 'Tab', chromeProbe({ submitter: failure() }, reads), undefined), null)
  assert.deepEqual(reads, [])
})

test('Chrome: reads that succeed with nothing pass as before', async () => {
  const { g } = gate()
  assert.equal(await g.checkClick('c', '#x', chromeProbe({ text: '', payment: false }), undefined), null)
  assert.equal(await g.checkClick('c', '#x', chromeProbe({ text: '詳細を見る', payment: undefined }), undefined), null)
  assert.equal(await g.checkEnter('c', 'Enter', chromeProbe({ submitter: null }), undefined), null)
  assert.equal(await g.checkEnter('c', 'Enter', chromeProbe({ submitter: '' }), undefined), null)
  assert.equal(await g.checkEnter('c', 'Enter', chromeProbe({ submitter: '検索' }), undefined), null)
  // A named ref is judged without reading the page.
  g.rememberSnapshot('c', { e1: { role: 'link', name: '商品の詳細' } }, '', 'https://shop.example.com/')
  const reads = []
  assert.equal(await g.checkClick('c', 'e1', chromeProbe({ text: failure() }, reads), undefined), null)
  assert.deepEqual(reads.filter(([kind]) => kind === 'text'), [])
  // Irreversible labels still stop with the usual reason.
  await assert.rejects(g.checkClick('c', '#buy', chromeProbe({ text: '注文を確定する' }), undefined), /取り消せません（支払い・注文の確定/)
})

test('a probe without the mark (the built-in route) still counts failed reads as nothing found', async () => {
  const { g } = gate()
  const quiet = { ...chromeProbe({ text: failure(), payment: failure(), submitter: failure() }), failClosed: undefined }
  assert.equal(await g.checkClick('c', '#x', quiet, undefined), null)
  assert.equal(await g.checkEnter('c', 'Enter', quiet, undefined), null)
})

test('the built-in route keeps its own stop and wording for failed reads', async () => {
  const dir = join(root, 'profile')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PRODUCTION_SITES_FILE), JSON.stringify({ sites: [] }))
  const calls = []
  const run = async (args) => {
    calls.push(args)
    if (args[0] === 'get') return args.includes('url') ? { url: 'https://shop.example.com/' } : { text: '次へ' }
    if (args[0] === 'eval') throw new Error('eval failed')
    return { ok: true }
  }
  const tools = Object.fromEntries(
    createTools({
      runOrca: run,
      worktreeArgs: () => [],
      productionSites: lazyProductionSites(() => createProductionSites({ env: { ORCA_USER_DATA_PATH: dir }, setIntervalFn: () => null }))
    }).map((t) => [t.name, t])
  )
  await assert.rejects(tools.click.run({ browserPageId: 'p1', element: '#next' }), (error) => {
    assert.equal(error.code, 'browser_confirmation_required')
    assert.match(error.message, /^ページからページの中身を確かめられなかったため、取り消せない操作/)
    return true
  })
  const approved = await tools.click.run({ browserPageId: 'p1', element: '#next', approval: '本人「次へ進んで」' })
  assert.match(approved.content[0].text, /本人の承認で実行しました（中身を確かめられない操作: 「#next」）/)
  await assert.rejects(tools.press.run({ browserPageId: 'p1', key: 'Enter' }), /フォームの送信ボタンの文言を確かめられなかった/)
  assert.equal(calls.filter((c) => c[0] === 'click').length, 1)
  assert.equal(calls.filter((c) => c[0] === 'keypress').length, 0)
})

// CYCLE-025: no such element is the usual error, not a stop ------------------------------------------
test('Chrome: an element that does not exist (or a stale ref) returns its own error, with no approval asked', async () => {
  const { BrowserError } = await import('../../plugins/orchimera-browser/worker/chrome/protocol.mjs')
  for (const [code, message] of [
    ['browser_element_not_found', 'No element matches #gone.'],
    ['browser_stale_ref', 'Unknown ref @e9. Take a new snapshot and use a ref from it.']
  ]) {
    const original = new BrowserError(code, message)
    for (const approval of [undefined, '本人「押して」と依頼']) {
      const { g, approvals } = gate()
      const reads = []
      await assert.rejects(g.checkClick('c', '#gone', chromeProbe({ text: original }, reads), approval), (error) => {
        assert.equal(error, original)
        assert.equal(error.code, code)
        assert.equal(error.message, message)
        return true
      })
      assert.deepEqual(reads, [['text', '#gone']])
      assert.deepEqual(approvals, [])
    }
  }
})

test('Chrome: other read errors, including other BrowserErrors, still stop', async () => {
  const { BrowserError } = await import('../../plugins/orchimera-browser/worker/chrome/protocol.mjs')
  for (const error of [new BrowserError('browser_error', 'Script failed'), new BrowserError('browser_relay_unavailable', 'gone'), new Error('CDP closed'), Object.assign(new Error('x'), { code: 'browser_element_not_found_ish' })]) {
    const { g } = gate()
    await assert.rejects(g.checkClick('c', '#x', chromeProbe({ text: error }), undefined), stops('押す対象の文言'), error.message)
  }
})

test('the built-in route (no mark) keeps counting a not-found text read as nothing found', async () => {
  const { BrowserError } = await import('../../plugins/orchimera-browser/worker/chrome/protocol.mjs')
  const { g } = gate()
  const quiet = { ...chromeProbe({ text: new BrowserError('browser_element_not_found', 'No element'), payment: false }), failClosed: undefined }
  assert.equal(await g.checkClick('c', '#gone', quiet, undefined), null)
})
