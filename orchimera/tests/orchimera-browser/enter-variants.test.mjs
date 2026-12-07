// Enter in any spelling (NumpadEnter, Control/Meta/Ctrl/Cmd/Shift/Alt+Enter, any case) and built-in
// `type` text with a line break get the same check as Enter: the focused form's submit button
// decides. Fake CLI, fake relay and a fake CDP only; no Orca, worker or browser.
// TEST_TMPDIR picks where the profile folders live.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { IrreversibleGate, isEnterKey } from '../../plugins/orchimera-browser/worker/chrome/guard.mjs'
import { insertText } from '../../plugins/orchimera-browser/worker/chrome/page-cdp.mjs'
import { createTools } from '../../plugins/orchimera-browser/mcp/tools.mjs'
import { lazyProductionSites } from '../../plugins/orchimera-browser/mcp/built-in-guard.mjs'
import { createProductionSites, PRODUCTION_SITES_FILE } from '../../plugins/orchimera-browser/worker/chrome/production-sites.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'enter-variants-'))
test.after(() => rmSync(root, { recursive: true, force: true }))
let counter = 0
function noMarks() {
  const dir = join(root, `profile-${counter++}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PRODUCTION_SITES_FILE), JSON.stringify({ sites: [] }))
  return lazyProductionSites(() => createProductionSites({ env: { ORCA_USER_DATA_PATH: dir }, setIntervalFn: () => null }))
}

const VARIANTS = ['Enter', 'NumpadEnter', 'Control+Enter', 'Meta+Enter', 'Ctrl+Enter', 'Cmd+Enter', 'Shift+Enter', 'Alt+Enter']
const SPELLINGS = ['enter', 'ENTER', 'control+enter', 'CTRL+ENTER', 'cmd+Enter', 'Ctrl + Enter', 'Ctrl-Enter', 'Control+Shift+Enter', 'numpadenter', 'Return', 'Meta+Return', '\n', '\r']
const NOT_ENTER = ['Tab', 'Escape', 'ArrowDown', 'Backspace', 'Meta+a', 'Control+c', 'Space', ' ', 'e', 'F5', 'Shift+Tab']

/** Fake `orca`: the focused form's submit button says `submitter` (an Error fails the read). */
function fakeCli({ submitter = null, url = 'https://shop.example.com/' } = {}) {
  const calls = []
  const run = async (args) => {
    calls.push(args)
    switch (args[0]) {
      case 'get':
        return { url }
      case 'eval': {
        const expression = args[args.indexOf('--expression') + 1]
        if (!expression.includes('activeElement')) throw new Error('unexpected eval')
        if (submitter instanceof Error) throw submitter
        return { result: String(submitter) }
      }
      default:
        return { ok: true }
    }
  }
  return { calls, run, sent: (command) => calls.filter((c) => c[0] === command) }
}

function builtIn(state) {
  const cli = fakeCli(state)
  const relay = []
  const tools = Object.fromEntries(
    createTools({
      runOrca: cli.run,
      worktreeArgs: () => [],
      productionSites: noMarks(),
      askChrome: async (method, params) => (relay.push({ method, params }), {}),
      askWorker: async () => ({ ok: true })
    }).map((t) => [t.name, t])
  )
  return { cli, relay, call: (name, args) => tools[name].run({ browserPageId: 'p1', ...args }) }
}

const stops = (pattern) => (error) => {
  assert.equal(error.code, 'browser_confirmation_required')
  if (pattern) assert.match(error.message, pattern)
  return true
}
const textOf = (result) => result.content[0].text

// The shared rule -------------------------------------------------------------------------------
test('every Enter variant and spelling counts as Enter; other keys do not', () => {
  for (const key of [...VARIANTS, ...SPELLINGS]) assert.equal(isEnterKey(key), true, JSON.stringify(key))
  for (const key of NOT_ENTER) assert.equal(isEnterKey(key), false, JSON.stringify(key))
  assert.equal(isEnterKey(undefined), false)
})

// Built-in route: press ---------------------------------------------------------------------------
test('built-in: each Enter variant on a send form stops before keypress, and runs with approval', async () => {
  for (const key of [...VARIANTS, 'ctrl+enter', 'CMD+ENTER']) {
    const { cli, call } = builtIn({ submitter: 'メッセージを送信' })
    await assert.rejects(call('press', { key }), stops(/送信: 「メッセージを送信」/), key)
    assert.equal(cli.sent('keypress').length, 0, key)
    const result = await call('press', { key, approval: '本人「送って」と依頼' })
    assert.deepEqual(cli.sent('keypress'), [['keypress', '--key', key, '--page', 'p1']], key)
    assert.match(textOf(result), /本人の承認で実行しました（送信: 「メッセージを送信」）/, key)
  }
})

test('built-in: an Enter variant whose form cannot be read stops', async () => {
  const { cli, call } = builtIn({ submitter: new Error('eval failed') })
  await assert.rejects(call('press', { key: 'Meta+Enter' }), stops(/フォームの送信ボタンの文言を確かめられなかった/))
  assert.equal(cli.sent('keypress').length, 0)
})

test('built-in: other keys and a harmless form go straight through, once', async () => {
  for (const key of NOT_ENTER) {
    const { cli, call } = builtIn({ submitter: '送信' })
    await call('press', { key })
    assert.deepEqual(cli.calls, [['keypress', '--key', key, '--page', 'p1']], key)
  }
  const harmless = builtIn({ submitter: '検索' })
  await harmless.call('press', { key: 'Control+Enter' })
  assert.equal(harmless.cli.sent('keypress').length, 1)
})

// Built-in route: type with a line break ------------------------------------------------------------
test('built-in: type with a line break on a send form stops, and runs with approval', async () => {
  for (const text of ['よろしくお願いします\n', 'a\r', 'line1\r\nline2']) {
    const { cli, call } = builtIn({ submitter: '注文を確定する' })
    await assert.rejects(call('type', { text }), stops(/支払い・注文の確定: 「注文を確定する」/), JSON.stringify(text))
    assert.equal(cli.sent('type').length, 0)
    const result = await call('type', { text, approval: '本人「この内容で注文して」' })
    assert.deepEqual(cli.sent('type'), [['type', '--input', text, '--page', 'p1']])
    assert.match(textOf(result), /本人の承認で実行しました/)
  }
})

test('built-in: type with a line break whose form cannot be read stops', async () => {
  const { cli, call } = builtIn({ submitter: new Error('eval failed') })
  await assert.rejects(call('type', { text: 'x\n' }), stops(/確かめられなかった/))
  assert.equal(cli.sent('type').length, 0)
})

test('built-in: type without a line break, or on a harmless form, is sent once as before', async () => {
  const plain = builtIn({ submitter: '送信' })
  await plain.call('type', { text: '本文だけ' })
  assert.deepEqual(plain.cli.calls, [['type', '--input', '本文だけ', '--page', 'p1']])
  const harmless = builtIn({ submitter: '検索' })
  await harmless.call('type', { text: 'query\n' })
  assert.equal(harmless.cli.sent('type').length, 1)
})

// Chrome route ------------------------------------------------------------------------------------
function chromeGate() {
  return new IrreversibleGate(Object.assign(() => [], { unsafe: () => false }))
}
const chromeProbe = (submitter, evaluated = []) => ({
  url: () => 'https://shop.example.com/',
  evaluate: async (expression) => {
    evaluated.push(expression)
    if (submitter instanceof Error) throw submitter
    return submitter
  },
  selectorText: async () => ''
})

test('Chrome: each Enter variant on a delete form stops, and runs with approval', async () => {
  for (const key of [...VARIANTS, 'cmd+enter']) {
    const gate = chromeGate()
    await assert.rejects(gate.checkEnter('c', key, chromeProbe('アカウントを削除'), undefined), stops(/削除・公開: 「アカウントを削除」/), key)
    assert.match(await gate.checkEnter('c', key, chromeProbe('アカウントを削除'), '本人「削除して」の依頼'), /本人の承認で実行しました/, key)
  }
  // Other keys are not looked at.
  const evaluated = []
  assert.equal(await chromeGate().checkEnter('c', 'Tab', chromeProbe('削除', evaluated), undefined), null)
  assert.deepEqual(evaluated, [])
})

test('Chrome: type stays insertText; a line break is inserted as text, with no key event', async () => {
  const sent = []
  await insertText(async (method, params) => void sent.push([method, params]), 'a\nb\r\n')
  assert.deepEqual(sent, [['Input.insertText', { text: 'a\nb\r\n' }]])
  // The tool sends it to the relay unchecked, as before (no page reads, no approval needed).
  const { cli, relay, call } = builtIn({ submitter: '送信' })
  await call('type', { browserPageId: 'chrome:p:1', text: '送信して\n' })
  assert.deepEqual(relay.filter((r) => r.method !== 'claim').map((r) => [r.method, r.params]), [['type', { page: 'chrome:p:1', text: '送信して\n' }]])
  assert.deepEqual(cli.calls, [])
})
