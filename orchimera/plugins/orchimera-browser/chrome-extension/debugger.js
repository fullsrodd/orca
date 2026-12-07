// One chrome.debugger connection per Orchimera tab; the app multiplexes everything onto it
// (design.md 5節). Attached on demand, dropped after 20 s idle so the infobar goes away.
import { DEBUGGER_IDLE_MS } from './constants.js'
import { PERMISSION_WATCH_SOURCE } from './permission-watch.js'

const attached = new Set()
const attaching = new Map()
const lastUsedAt = new Map()
const holds = new Set()
// Tabs the person holds through the window mirror: no debugger, so sites see a plain Chrome.
const mirrored = new Set()
let onIdleDetach = () => {}

export function onDebuggerIdleDetach(callback) {
  onIdleDetach = callback
}

export function isAttached(tabId) {
  return attached.has(tabId)
}

export function forgetTab(tabId) {
  attached.delete(tabId)
  lastUsedAt.delete(tabId)
  holds.delete(tabId)
  mirrored.delete(tabId)
}

export function isMirrored(tabId) {
  return mirrored.has(tabId)
}

/** While on, the tab refuses every CDP command instead of attaching again. */
export async function setMirrored(tabId, on) {
  if (!on) {
    mirrored.delete(tabId)
    return false
  }
  mirrored.add(tabId)
  const wasAttached = attached.has(tabId) || attaching.has(tabId)
  await attaching.get(tabId)?.catch(() => {})
  await detach(tabId)
  return wasAttached
}

async function attachOnce(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, '1.3')
  } catch (error) {
    // Ours from before a service-worker restart: take it over rather than fail.
    if (!String(error?.message ?? error).includes('Another debugger is already attached')) {
      throw error
    }
    await chrome.debugger.detach({ tabId }).catch(() => {})
    await chrome.debugger.attach({ tabId }, '1.3')
  }
  attached.add(tabId)
  // Events the app needs even when agent-browser has not asked yet (dialogs, navigation).
  await chrome.debugger.sendCommand({ tabId }, 'Page.enable', {}).catch(() => {})
  // Only on Orchimera tabs, and only while ours: the person's other pages stay untouched.
  await chrome.debugger
    .sendCommand({ tabId }, 'Page.addScriptToEvaluateOnNewDocument', {
      source: PERMISSION_WATCH_SOURCE
    })
    .catch(() => {})
  await chrome.debugger
    .sendCommand({ tabId }, 'Runtime.evaluate', { expression: PERMISSION_WATCH_SOURCE })
    .catch(() => {})
}

export function ensureAttached(tabId) {
  if (mirrored.has(tabId)) {
    return Promise.reject(new Error('This tab is with the person (window mirror); CDP is off.'))
  }
  if (attached.has(tabId)) {
    return Promise.resolve()
  }
  const pending = attaching.get(tabId)
  if (pending) {
    return pending
  }
  const attach = attachOnce(tabId).finally(() => attaching.delete(tabId))
  attaching.set(tabId, attach)
  return attach
}

export async function send(tabId, sessionId, method, params) {
  lastUsedAt.set(tabId, Date.now())
  await ensureAttached(tabId)
  const target = sessionId ? { tabId, sessionId } : { tabId }
  try {
    return await chrome.debugger.sendCommand(target, method, params ?? {})
  } catch (error) {
    const message = String(error?.message ?? error)
    // Same retry Claude in Chrome makes (claude-in-chrome-ux.md 6): reattach once.
    if (!/not attached|detached while handling/i.test(message) || sessionId) {
      throw error
    }
    attached.delete(tabId)
    await ensureAttached(tabId)
    return chrome.debugger.sendCommand(target, method, params ?? {})
  }
}

export function setHold(tabId, hold) {
  if (hold) {
    holds.add(tabId)
  } else {
    holds.delete(tabId)
    lastUsedAt.set(tabId, Date.now())
  }
}

export async function detach(tabId) {
  if (!attached.has(tabId)) {
    return
  }
  attached.delete(tabId)
  await chrome.debugger.detach({ tabId }).catch(() => {})
}

export function markDetached(tabId) {
  attached.delete(tabId)
}

/** Called on a timer: idle tabs nobody is watching lose the debugger and its infobar. */
export async function sweepIdle(now = Date.now()) {
  for (const tabId of attached) {
    if (holds.has(tabId) || now - (lastUsedAt.get(tabId) ?? 0) < DEBUGGER_IDLE_MS) {
      continue
    }
    await detach(tabId)
    // Our own detach fires no onDetach for us (feasibility.md (a)), so say it here.
    onIdleDetach(tabId)
  }
}
