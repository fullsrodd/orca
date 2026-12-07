// What the agent does to one tab, in plain CDP through the extension's debugger: an accessibility
// snapshot with @e refs, and clicks/typing as real input events. Orchimera ran agent-browser
// against a CDP proxy for this; the plugin speaks CDP itself so it needs no binary or WebSocket.
import { BrowserError } from './protocol.mjs'

const MAX_SNAPSHOT_CHARS = 120_000
const LOAD_TIMEOUT_MS = 30_000

const REF_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton',
  'treeitem', 'textField', 'TextField', 'PopUpButton'
])
const SKIP_ROLES = new Set(['none', 'presentation', 'InlineTextBox', 'LineBreak', 'ListMarker'])
const PASS_THROUGH = new Set(['generic', 'GenericContainer', 'Section', 'group', 'paragraph', 'Div'])

const value = (field) => (field && 'value' in field ? field.value : undefined)

function props(node) {
  const out = []
  for (const p of node.properties ?? []) {
    const v = value(p.value)
    if (p.name === 'checked' && v !== undefined && v !== 'false') out.push(v === 'mixed' ? 'checked=mixed' : 'checked')
    else if (p.name === 'expanded') out.push(`expanded=${v}`)
    else if (p.name === 'disabled' && v) out.push('disabled')
    else if (p.name === 'selected' && v) out.push('selected')
    else if (p.name === 'level') out.push(`level=${v}`)
    else if (p.name === 'required' && v) out.push('required')
  }
  return out
}

const quote = (s) => JSON.stringify(String(s).replace(/\s+/g, ' ').trim().slice(0, 300))

/** `{ text, refs }`; refs map `e3` to `{ backendNodeId, role, name }`. */
export async function takeSnapshot(cdp) {
  const { nodes = [] } = await cdp('Accessibility.getFullAXTree', {})
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const root = nodes.find((n) => !n.parentId) ?? nodes[0]
  const refs = {}
  const lines = []
  let next = 1
  let size = 0
  let truncated = false
  const walk = (node, depth, parentName) => {
    if (!node || truncated) return
    const role = value(node.role) ?? ''
    const name = String(value(node.name) ?? '').trim()
    const kids = (node.childIds ?? []).map((id) => byId.get(id))
    if (node.ignored || SKIP_ROLES.has(role) || role === 'RootWebArea' || role === 'WebArea') {
      if (role === 'RootWebArea' && depth === 0 && name) lines.push(`- document ${quote(name)}`)
      for (const kid of kids) walk(kid, depth, parentName)
      return
    }
    if (role === 'StaticText') {
      if (name && name !== parentName) emit(depth, `- text: ${quote(name)}`)
      return
    }
    if (PASS_THROUGH.has(role) && !name) {
      for (const kid of kids) walk(kid, depth, parentName)
      return
    }
    let line = `- ${role}${name ? ` ${quote(name)}` : ''}`
    if (REF_ROLES.has(role) && node.backendDOMNodeId) {
      const ref = `e${next++}`
      refs[ref] = { backendNodeId: node.backendDOMNodeId, role, name }
      const v = value(node.value)
      if (v !== undefined && v !== '' && role !== 'link') line += ` value=${quote(v)}`
      line += ` [ref=${ref}]`
    }
    const extra = props(node)
    if (extra.length) line += ` [${extra.join(', ')}]`
    emit(depth, line)
    for (const kid of kids) walk(kid, depth + 1, name)
  }
  const emit = (depth, line) => {
    const text = `${'  '.repeat(depth)}${line}`
    size += text.length + 1
    if (size > MAX_SNAPSHOT_CHARS) {
      truncated = true
      return
    }
    lines.push(text)
  }
  walk(root, 0, '')
  if (truncated) lines.push('- (snapshot cut here: the page is very long; scroll or use wait/selector to narrow)')
  return { text: lines.join('\n'), refs }
}

export async function evaluate(cdp, expression, awaitPromise = false) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
  if (result?.exceptionDetails) {
    throw new BrowserError('browser_error', result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'Script failed')
  }
  return result?.result?.value
}

export async function location(cdp) {
  const v = await evaluate(cdp, '({ url: location.href, title: document.title })').catch(() => null)
  return v && typeof v === 'object' ? v : { url: '', title: '' }
}

/** `@e3`/`e3` from the last snapshot, or a CSS selector, as a DOM backend node id. */
export async function resolveElement(cdp, refs, element) {
  const key = String(element).trim().replace(/^@/, '')
  if (/^e\d+$/.test(key)) {
    const ref = refs?.[key]
    if (!ref) {
      throw new BrowserError('browser_stale_ref', `Unknown ref @${key}. Take a new snapshot and use a ref from it.`)
    }
    return ref.backendNodeId
  }
  const found = await cdp('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(element)})` })
  const objectId = found?.result?.objectId
  if (!objectId) {
    throw new BrowserError('browser_element_not_found', `No element matches ${element}.`)
  }
  const described = await cdp('DOM.describeNode', { objectId })
  return described.node.backendNodeId
}

async function objectOf(cdp, backendNodeId) {
  const resolved = await cdp('DOM.resolveNode', { backendNodeId }).catch(() => null)
  const objectId = resolved?.object?.objectId
  if (!objectId) {
    throw new BrowserError('browser_stale_ref', 'That element is gone from the page. Take a new snapshot.')
  }
  return objectId
}

export async function callOn(cdp, backendNodeId, fn, args = []) {
  const objectId = await objectOf(cdp, backendNodeId)
  const result = await cdp('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: fn,
    arguments: args.map((v) => ({ value: v })),
    returnByValue: true,
    awaitPromise: true
  })
  if (result?.exceptionDetails) {
    throw new BrowserError('browser_error', result.exceptionDetails.exception?.description ?? 'Script failed')
  }
  return result?.result?.value
}

export async function elementText(cdp, backendNodeId) {
  return callOn(cdp, backendNodeId, 'function () { return (this.innerText || this.value || this.getAttribute("aria-label") || this.textContent || "").slice(0, 200) }')
}

async function centerOf(cdp, backendNodeId) {
  await cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {})
  const { quads = [] } = (await cdp('DOM.getContentQuads', { backendNodeId }).catch(() => ({}))) ?? {}
  const quad = quads.find((q) => Math.abs((q[4] - q[0]) * (q[5] - q[1])) > 1) ?? quads[0]
  if (!quad) {
    return null
  }
  return { x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 }
}

export async function clickNode(cdp, backendNodeId) {
  const at = await centerOf(cdp, backendNodeId)
  if (!at) {
    // Not laid out (zero size, hidden): the DOM click is the closest a person could get.
    await callOn(cdp, backendNodeId, 'function () { this.click() }')
    return
  }
  // A real mouse always arrives before it presses; pages that arm on hover ignore a bare press.
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
  }
}

const SET_VALUE = `function (value) {
  this.scrollIntoView({ block: 'center' })
  this.focus()
  if (this.isContentEditable) {
    this.textContent = value
  } else {
    const proto = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : this instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(this, value); else this.value = value
  }
  this.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
}`

export async function fillNode(cdp, backendNodeId, text) {
  await callOn(cdp, backendNodeId, SET_VALUE, [text])
}

const SELECT_OPTION = `function (wanted) {
  if (!(this instanceof HTMLSelectElement)) return 'not-select'
  const option = [...this.options].find((o) => o.value === wanted) || [...this.options].find((o) => o.label.trim() === wanted || o.text.trim() === wanted)
  if (!option) return 'no-option'
  this.value = option.value
  this.dispatchEvent(new Event('input', { bubbles: true }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  return 'ok'
}`

export async function selectNode(cdp, backendNodeId, wanted) {
  const outcome = await callOn(cdp, backendNodeId, SELECT_OPTION, [wanted])
  if (outcome === 'not-select') throw new BrowserError('browser_error', 'That element is not a <select>.')
  if (outcome === 'no-option') throw new BrowserError('browser_error', `No option with value or label ${wanted}.`)
}

export async function isChecked(cdp, backendNodeId) {
  return callOn(cdp, backendNodeId, 'function () { return "checked" in this ? this.checked : this.getAttribute("aria-checked") === "true" }')
}

/** Chunks keep each message under the extension's 1 MB inbound limit. */
export async function insertText(cdp, text) {
  for (let i = 0; i < text.length; i += 100_000) {
    await cdp('Input.insertText', { text: text.slice(i, i + 100_000) })
  }
}

const KEYS = {
  Enter: [13, 'Enter', '\r'], Tab: [9, 'Tab'], Escape: [27, 'Escape'], Backspace: [8, 'Backspace'],
  Delete: [46, 'Delete'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'], Home: [36, 'Home'], End: [35, 'End'], PageUp: [33, 'PageUp'],
  PageDown: [34, 'PageDown'], Space: [32, 'Space', ' '], ' ': [32, 'Space', ' ']
}
const MODIFIERS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 }
// macOS Chrome runs these editing shortcuts as commands, not from the key event alone.
const MAC_COMMANDS = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' }

export function keyEvent(chord) {
  const parts = String(chord).split('+')
  const keyName = parts.pop() || '+'
  let modifiers = 0
  for (const part of parts) {
    if (!(part in MODIFIERS)) throw new BrowserError('invalid_argument', `Unknown modifier ${part} in ${chord}.`)
    modifiers |= MODIFIERS[part]
  }
  const known = KEYS[keyName] ?? (/^F([1-9]|1[0-2])$/.test(keyName) ? [111 + Number(keyName.slice(1)), keyName] : null)
  let key, code, vk, text
  if (known) {
    ;[vk, code, text] = known
    key = keyName === 'Space' ? ' ' : keyName
  } else if ([...keyName].length === 1) {
    key = keyName
    const upper = keyName.toUpperCase()
    code = /[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(keyName) ? `Digit${keyName}` : ''
    vk = /[A-Z0-9]/.test(upper) ? upper.charCodeAt(0) : 0
    text = keyName
  } else {
    throw new BrowserError('invalid_argument', `Unknown key ${keyName}.`)
  }
  // A chord with Control/Meta/Alt types nothing.
  if (modifiers & 7) text = undefined
  const commands = modifiers === 4 && MAC_COMMANDS[key.toLowerCase()] ? [MAC_COMMANDS[key.toLowerCase()]] : undefined
  return { key, code, windowsVirtualKeyCode: vk, modifiers, text, commands }
}

export async function pressKey(cdp, chord) {
  const k = keyEvent(chord)
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode, modifiers: k.modifiers }
  await cdp('Input.dispatchKeyEvent', {
    type: k.text ? 'keyDown' : 'rawKeyDown',
    ...base,
    ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}),
    ...(k.commands ? { commands: k.commands } : {})
  })
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

export async function waitForLoad(cdp, timeoutMs = LOAD_TIMEOUT_MS) {
  const until = Date.now() + timeoutMs
  // Give the navigation a moment to replace the old document before reading readyState.
  await new Promise((r) => setTimeout(r, 150))
  while (Date.now() < until) {
    const state = await evaluate(cdp, 'document.readyState').catch(() => null)
    if (state === 'complete' || state === 'interactive') {
      return
    }
    await new Promise((r) => setTimeout(r, 200))
  }
}

export async function wheelAtMiddle(cdp, deltaY) {
  const metrics = await cdp('Page.getLayoutMetrics', {}).catch(() => null)
  const width = metrics?.cssLayoutViewport?.clientWidth
  const height = metrics?.cssLayoutViewport?.clientHeight
  if (!width || !height) {
    await evaluate(cdp, `window.scrollBy(0, ${Number(deltaY)})`)
    return
  }
  // A wheel at the middle, like a person: a modal's own scroller moves, not only the page behind.
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(width / 2), y: Math.round(height / 2), deltaX: 0, deltaY })
}

/** Polls text / URL substring / selector; resolves when every given condition holds. */
export async function waitFor(cdp, { text, url, selector }, timeoutMs) {
  const until = Date.now() + timeoutMs
  const checks = []
  if (text) checks.push(`(document.body?.innerText ?? '').includes(${JSON.stringify(text)})`)
  if (url) checks.push(`location.href.includes(${JSON.stringify(url)})`)
  if (selector) checks.push(`!!document.querySelector(${JSON.stringify(selector)})`)
  if (!checks.length) {
    await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 60_000)))
    return
  }
  const expression = checks.join(' && ')
  while (Date.now() < until) {
    if ((await evaluate(cdp, expression).catch(() => false)) === true) {
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new BrowserError('browser_timeout', `Timed out waiting for browser condition after ${timeoutMs}ms.`)
}
