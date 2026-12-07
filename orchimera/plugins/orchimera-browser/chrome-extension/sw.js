// The Orchimera extension's service worker: relays the app's CDP commands into the tabs of the
// "Orchimera" group and shows the app's state on them. It decides nothing about that state.
import {
  CAPABILITIES,
  KEEPALIVE_MS,
  NATIVE_HOST,
  PROTOCOL,
  RECONNECT_DELAYS_MS,
  isDebuggableUrl
} from './constants.js'
import {
  addToOrchimeraGroup,
  shortenLegacyGroups,
  isInOrchimeraGroup,
  removeFromGroup,
  setGroupMark
} from './tab-groups.js'
import * as dbg from './debugger.js'

const managed = new Map() // tabId -> { origin }
const controls = new Map() // tabId -> last control message
const restoreAfterDialog = new Map() // tabId -> tab to bring back after a beforeunload
const activeByWindow = new Map() // windowId -> [current, previous]
// Groups where the person dismissed the "working in this group" pill (claude-in-chrome-ux.md 3-4).
const dismissedGroups = new Set()
const SITE_PERMISSIONS = new Set([
  'notifications',
  'geolocation',
  'camera',
  'microphone',
  'clipboard',
  'midi',
  'other'
])
// A new group has no title for a moment; its tab's group change must not read as leaving it.
const grouping = new Set()
let port = null
let welcomed = false
let rejected = null
let reconnectAttempt = 0
let reconnectTimer = null
let keepalive = null

// ---------- persistence across service-worker restarts ----------

async function profileIdentity() {
  const stored = await chrome.storage.local.get(['profileKey', 'profileName'])
  let profileKey = stored.profileKey
  if (!profileKey) {
    profileKey = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    await chrome.storage.local.set({ profileKey })
  }
  // decisions.md 10: a name the person gives; Chrome's profile name needs `identity`, so "Chrome".
  return { profileKey, profileName: stored.profileName || 'Chrome' }
}

async function saveManaged() {
  await chrome.storage.session.set({ managed: [...managed].map(([tab, v]) => [tab, v.origin]) })
}

async function restoreManaged() {
  const { managed: saved = [] } = await chrome.storage.session.get('managed')
  for (const [tabId, origin] of saved) {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (tab && (await isInOrchimeraGroup(tab))) {
      managed.set(tabId, { origin })
    }
  }
  // Why: reloading the extension for an update empties session storage; the tabs still sit in
  // their Orchimera groups, and dropping them made the person hand every tab over again.
  let adopted = false
  for (const tab of await chrome.tabs.query({ windowType: 'normal' })) {
    if (!managed.has(tab.id) && isDebuggableUrl(tab.url) && (await isInOrchimeraGroup(tab))) {
      managed.set(tab.id, { origin: 'person' })
      adopted = true
    }
  }
  if (adopted) {
    await saveManaged()
  }
}

// ---------- connection to the app ----------

function post(message) {
  if (port && welcomed) {
    port.postMessage(message)
  }
}

function tabInfo(tab, origin) {
  return { tab: tab.id, url: tab.url ?? '', title: tab.title ?? '', origin }
}

let connecting = null

// Startup, install, the alarm and the retry timer can all ask at once; only one port may exist.
function connect() {
  connecting ??= openPort().finally(() => {
    connecting = null
  })
  return connecting
}

async function openPort() {
  if (port) {
    return
  }
  clearTimeout(reconnectTimer)
  const identity = await profileIdentity()
  const tabs = []
  for (const [tabId, { origin }] of managed) {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (tab) {
      tabs.push(tabInfo(tab, origin))
    }
  }
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST)
  } catch {
    scheduleReconnect()
    return
  }
  welcomed = false
  const opened = port
  port.onMessage.addListener((message) => void onAppMessage(message))
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError
    if (port !== opened) {
      return
    }
    port = null
    welcomed = false
    clearInterval(keepalive)
    keepalive = null
    void refreshBadge()
    scheduleReconnect()
  })
  port.postMessage({
    type: 'hello',
    protocol: PROTOCOL,
    extensionVersion: chrome.runtime.getManifest().version,
    capabilities: CAPABILITIES,
    ...identity,
    tabs
  })
}

// Why: Chrome keeps running the unpacked copy it loaded even after the app rewrites the folder
// with a newer version, so a fix to the overlay never reached the person's tabs until a restart.
async function reloadIfUpdated() {
  try {
    const onDisk = await (
      await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })
    ).json()
    if (onDisk?.version && onDisk.version !== chrome.runtime.getManifest().version) {
      chrome.runtime.reload()
    }
  } catch {
    // An unreadable manifest leaves the running copy in place.
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer)
  // The app is not running or refused us; the minute alarm keeps trying after the last delay.
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt++, RECONNECT_DELAYS_MS.length - 1)]
  if (!rejected) {
    reconnectTimer = setTimeout(() => void connect(), delay)
  }
}

async function onAppMessage(message) {
  switch (message?.type) {
    case 'welcome':
      welcomed = true
      rejected = null
      reconnectAttempt = 0
      keepalive ??= setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_MS)
      await refreshBadge()
      void reloadIfUpdated()
      return
    case 'reject':
      rejected = message.reason
      await refreshBadge()
      return
    case 'ping':
      port?.postMessage({ type: 'pong' })
      return
    case 'cdp':
      return onCdp(message)
    case 'request':
      return onRequest(message)
    case 'debugger.hold':
      dbg.setHold(message.tab, message.hold)
      return
    case 'control':
      return onControl(message)
    case 'cursor':
      chrome.tabs.sendMessage(message.tab, { type: 'ORCA_CURSOR', ...message }).catch(() => {})
      return
    case 'notice':
      chrome.tabs
        .sendMessage(message.tab, { type: 'ORCA_NOTICE', title: message.title, text: message.text })
        .catch(() => {})
  }
}

async function onCdp({ id, tab, sessionId, method, params }) {
  if (!managed.has(tab)) {
    post({
      type: 'cdp.result',
      id,
      error: { message: `Tab ${tab} is not in the Orchimera group.` }
    })
    return
  }
  try {
    if (isAgentPress(method, params)) {
      await armAgentPress(tab)
    }
    const result = await dbg.send(tab, sessionId, method, params)
    post({ type: 'cdp.result', id, result: result ?? {} })
  } catch (error) {
    post({ type: 'cdp.result', id, error: { message: String(error?.message ?? error) } })
  }
}

// A click or Enter the agent sends: the page hears of it first, so a new-tab link it lands on
// opens behind (a foreground tab pulls Chrome in front of whatever the person is doing).
function isAgentPress(method, params) {
  if (method === 'Input.dispatchMouseEvent') {
    return params?.type === 'mousePressed'
  }
  return (
    method === 'Input.dispatchKeyEvent' &&
    (params?.type === 'keyDown' || params?.type === 'rawKeyDown') &&
    params?.key === 'Enter'
  )
}

async function armAgentPress(tab) {
  await Promise.race([
    chrome.tabs.sendMessage(tab, { type: 'ORCA_AGENT_PRESS' }).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 150))
  ])
}

async function openBehind(fromTab, url) {
  const tab = await chrome.tabs.create({
    windowId: fromTab.windowId,
    index: fromTab.index + 1,
    openerTabId: fromTab.id,
    url,
    active: false
  })
  // Managed before grouping, so the group change is not read as the person handing it over.
  managed.set(tab.id, { origin: 'agent' })
  if (fromTab.groupId >= 0) {
    await chrome.tabs.group({ groupId: fromTab.groupId, tabIds: [tab.id] }).catch(() => {})
  }
  await adopt(tab, 'agent')
}

async function onRequest(message) {
  const reply = (result) => post({ type: 'result', id: message.id, result })
  const fail = (code, text) =>
    post({ type: 'result', id: message.id, error: { code, message: text } })
  try {
    if (message.op === 'tab.open') {
      // In the window the person used last, without switching away from what they look at.
      const window = await chrome.windows
        .getLastFocused({ windowTypes: ['normal'] })
        .catch(() => null)
      const tab = window
        ? await chrome.tabs.create({ windowId: window.id, url: message.url, active: false })
        : (await chrome.windows.create({ url: message.url, focused: false })).tabs[0]
      managed.set(tab.id, { origin: 'agent' })
      await group(tab, message.group)
      await saveManaged()
      reply(tabInfo(tab, 'agent'))
      return
    }
    // The person picks one of these in Orchimera; listing alone hands nothing over.
    if (message.op === 'tabs.listLendable') {
      reply({ tabs: await lendableTabs() })
      return
    }
    if (message.op === 'tab.lend') {
      const tab = await chrome.tabs.get(message.tab).catch(() => null)
      if (tab && managed.has(tab.id)) {
        reply(tabInfo(tab, managed.get(tab.id).origin))
        return
      }
      const refusal = await lendRefusal(tab)
      if (refusal) {
        fail(refusal.code, refusal.message)
        return
      }
      await group(tab)
      await adopt(tab, 'person')
      reply(tabInfo(tab, 'person'))
      return
    }
    if (!managed.has(message.tab)) {
      fail('browser_tab_not_found', 'That tab is not in the Orchimera group.')
      return
    }
    if (message.op === 'tab.group') {
      // The tab's workspace became known: it moves beside that workspace's other tabs.
      const tab = await chrome.tabs.get(message.tab)
      await group(tab, message.group)
      reply({ grouped: true })
    } else if (message.op === 'tab.close') {
      await chrome.tabs.remove(message.tab)
      reply({ closed: true })
    } else if (message.op === 'tab.prepareLeave') {
      reply({ muted: await muteLeaveDialog(message.tab) })
    } else if (message.op === 'tab.mirror') {
      reply(await mirrorTab(message.tab, message.on === true))
    } else if (message.op === 'tab.focus') {
      const tab = await chrome.tabs.update(message.tab, { active: true })
      await chrome.windows.update(tab.windowId, { focused: true })
      reply({ focused: true })
    }
  } catch (error) {
    fail('browser_error', String(error?.message ?? error))
  }
}

// The person takes the tab through a picture of its window: shown in front of its window, and
// without the debugger, which sign-in pages (Google) refuse and which hides saved passwords.
async function mirrorTab(tabId, on) {
  if (!on) {
    await dbg.setMirrored(tabId, false)
    return { mirrored: false }
  }
  const tab = await chrome.tabs.update(tabId, { active: true })
  const wasAttached = await dbg.setMirrored(tabId, true)
  if (wasAttached) {
    // Our own detach fires no onDetach for us, so say it like the idle sweep does.
    post({ type: 'cdp.detached', tab: tabId, reason: 'mirror' })
  }
  const win = await chrome.windows.get(tab.windowId)
  return {
    mirrored: true,
    window: {
      left: win.left ?? 0,
      top: win.top ?? 0,
      width: win.width ?? 0,
      height: win.height ?? 0,
      state: win.state ?? 'normal'
    },
    title: tab.title ?? ''
  }
}

// ---------- the page overlay and the group's mark ----------

async function onControl(message) {
  controls.set(message.tab, message)
  if (message.phase !== 'paused' && dbg.isMirrored(message.tab)) {
    await dbg.setMirrored(message.tab, false)
  }
  chrome.tabs.sendMessage(message.tab, { type: 'ORCA_CONTROL', control: message }).catch(() => {})
  const tab = await chrome.tabs.get(message.tab).catch(() => null)
  if (tab && tab.groupId >= 0) {
    const tabIds = await groupTabs(tab.groupId)
    await setGroupMark(tab.groupId, groupMark(tab.groupId, tabIds))
    refreshGroupIndicators(tab.groupId, tabIds)
  }
  await refreshBadge()
}

/** The tab the agent works in now, within a group; null when it is quiet there. */
function workingTabIn(tabIds) {
  return (
    tabIds.find((id) => {
      const state = controls.get(id)
      return state?.phase === 'available' && state.agentRecentlyActive
    }) ?? null
  )
}

function groupIndicator(groupId, tabIds, tabId) {
  const main = workingTabIn(tabIds)
  return {
    active: main !== null && main !== tabId && !dismissedGroups.has(groupId),
    mainTab: main
  }
}

// The other Orchimera tabs in the group get a quiet pill while the agent works in one of them.
function refreshGroupIndicators(groupId, tabIds) {
  if (workingTabIn(tabIds) === null) {
    dismissedGroups.delete(groupId)
  }
  for (const id of tabIds) {
    if (managed.has(id)) {
      chrome.tabs
        .sendMessage(id, { type: 'ORCA_GROUP', group: groupIndicator(groupId, tabIds, id) })
        .catch(() => {})
    }
  }
}

async function groupTabs(groupId) {
  return (await chrome.tabs.query({ groupId })).map((tab) => tab.id)
}

function groupMark(_groupId, tabIds) {
  const states = tabIds.map((id) => controls.get(id)).filter(Boolean)
  if (states.some((state) => state.phase !== 'available')) {
    return 'waiting'
  }
  if (states.some((state) => state.agentRecentlyActive)) {
    return 'working'
  }
  return states.length > 0 ? 'done' : null
}

async function refreshBadge() {
  const working = [...controls.values()].some((state) => state.agentRecentlyActive)
  const waiting = [...controls.values()].some((state) => state.phase !== 'available')
  await chrome.action.setBadgeBackgroundColor({ color: '#C6613F' })
  await chrome.action.setBadgeText({ text: rejected ? '!' : waiting ? '!' : working ? 'AI' : '' })
  const title = rejected
    ? rejected === 'update-orchimera'
      ? 'Orchimera を更新してください'
      : '拡張を更新してください'
    : port && welcomed
      ? 'このタブをAIに渡す'
      : 'Orchimera とつながっていません（Orchimera を開くと自動でつながります）'
  await chrome.action.setTitle({ title })
}

// ---------- tabs entering and leaving the group ----------

async function group(tab, label) {
  grouping.add(tab.id)
  try {
    await addToOrchimeraGroup(tab, label)
  } finally {
    grouping.delete(tab.id)
  }
}

async function adopt(tab, origin) {
  managed.set(tab.id, { origin })
  await saveManaged()
  post({ type: 'tab.added', ...tabInfo(tab, origin) })
}

async function release(tabId, why) {
  if (!managed.delete(tabId)) {
    return
  }
  controls.delete(tabId)
  restoreAfterDialog.delete(tabId)
  await dbg.detach(tabId)
  dbg.forgetTab(tabId)
  await saveManaged()
  chrome.tabs.sendMessage(tabId, { type: 'ORCA_RELEASED' }).catch(() => {})
  post({ type: 'tab.removed', tab: tabId, why })
  await refreshBadge()
}

// Tabs outside every group, in normal windows: what the person may lend from Orchimera.
async function lendableTabs() {
  const tabs = await chrome.tabs.query({ windowType: 'normal' })
  return tabs
    .filter(
      (tab) =>
        !managed.has(tab.id) &&
        (tab.groupId === undefined || tab.groupId < 0) &&
        isDebuggableUrl(tab.url)
    )
    .slice(0, 200)
    .map((tab) => ({
      tab: tab.id,
      url: tab.url ?? '',
      title: tab.title ?? '',
      active: Boolean(tab.active)
    }))
}

async function lendRefusal(tab) {
  if (!tab) {
    return { code: 'browser_tab_not_found', message: 'そのタブはもう閉じられています。' }
  }
  if (!isDebuggableUrl(tab.url)) {
    return { code: 'browser_tab_not_lendable', message: 'このページはAIに渡せません。' }
  }
  // Another group may be Claude in Chrome's: never take its tab (design.md 10節).
  if (tab.groupId >= 0 && !(await isInOrchimeraGroup(tab))) {
    return {
      code: 'browser_tab_not_lendable',
      message: 'ほかのまとまりに入っているタブです。まとまりから外してから渡してください。'
    }
  }
  return null
}

// "このタブをAIに渡す": the person hands over the tab they are on, or takes it back.
chrome.action.onClicked.addListener(async (tab) => {
  if (managed.has(tab.id)) {
    await removeFromGroup(tab.id)
    return
  }
  const refuse = async (title) => {
    await chrome.action.setBadgeText({ tabId: tab.id, text: '×' })
    await chrome.action.setTitle({ tabId: tab.id, title })
    setTimeout(() => void chrome.action.setBadgeText({ tabId: tab.id, text: '' }), 2_500)
  }
  if (!isDebuggableUrl(tab.url)) {
    await refuse('このページはAIに渡せません')
    return
  }
  // Another group may be Claude in Chrome's: never take its tab (design.md 10節).
  if (tab.groupId >= 0 && !(await isInOrchimeraGroup(tab))) {
    await refuse('ほかのまとまりに入っているタブです。まとまりから外してから渡してください')
    return
  }
  await group(tab)
  await adopt(tab, 'person')
})

chrome.tabs.onRemoved.addListener((tabId) => void release(tabId, 'closed'))

chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  if (grouping.has(tabId)) {
    return
  }
  if (managed.has(tabId)) {
    if ('groupId' in change && !(await isInOrchimeraGroup(tab))) {
      await release(tabId, 'ungrouped')
      return
    }
    if (change.url || change.title || change.status === 'complete') {
      post({ type: 'tab.updated', tab: tabId, url: tab.url ?? '', title: tab.title ?? '' })
    }
    return
  }
  // A tab the person dragged into the group is handed to the agent.
  if ('groupId' in change && (await isInOrchimeraGroup(tab)) && isDebuggableUrl(tab.url)) {
    await adopt(tab, 'person')
  }
})

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  const [current] = activeByWindow.get(windowId) ?? []
  activeByWindow.set(windowId, [tabId, current])
})

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    post({ type: 'focus', at: Date.now() })
  }
})

// ---------- debugger events ----------

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!managed.has(source.tabId)) {
    return
  }
  if (method === 'Page.javascriptDialogOpening' && params?.type === 'beforeunload') {
    noteBeforeunload(source.tabId)
  }
  if (method === 'Page.javascriptDialogClosed') {
    void restoreForeground(source.tabId)
  }
  post({ type: 'cdp.event', tab: source.tabId, sessionId: source.sessionId, method, params })
})

chrome.debugger.onDetach.addListener((source, reason) => {
  dbg.markDetached(source.tabId)
  if (managed.has(source.tabId)) {
    post({ type: 'cdp.detached', tab: source.tabId, reason })
  }
})

dbg.onDebuggerIdleDetach((tabId) => post({ type: 'cdp.detached', tab: tabId, reason: 'idle' }))

// A background tab's leave-site dialog pulls it to the front (feasibility.md (g)); while the
// agent acts, put the person's own tab back once the dialog is answered.
function noteBeforeunload(tabId) {
  if (controls.get(tabId)?.phase !== 'available') {
    return
  }
  void chrome.tabs.get(tabId).then((tab) => {
    const [current, previous] = activeByWindow.get(tab.windowId) ?? []
    const back = current === tabId ? previous : current
    if (back !== undefined && back !== tabId) {
      restoreAfterDialog.set(tabId, back)
    }
  })
}

async function restoreForeground(tabId) {
  const back = restoreAfterDialog.get(tabId)
  restoreAfterDialog.delete(tabId)
  const tab = back === undefined ? null : await chrome.tabs.get(tabId).catch(() => null)
  if (tab?.active) {
    await chrome.tabs.update(back, { active: true }).catch(() => {})
  }
}

// The rule decided on 2026-11-19: prevent first. On a tab the person is not looking at, the
// agent's own navigation or close must not raise "Leave site?" (it would pull the tab to the
// front). A capturing listener at the window runs before the page's own handlers and stops them.
// Never on the tab the person is using: that could drop what they are typing.
const MUTE_LEAVE_DIALOG = `(() => { window.onbeforeunload = null; window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), { capture: true }); return true })()`

async function muteLeaveDialog(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!tab) {
    return false
  }
  const window = await chrome.windows.get(tab.windowId).catch(() => null)
  if (tab.active && window?.focused) {
    return false
  }
  await dbg
    .send(tabId, undefined, 'Runtime.evaluate', { expression: MUTE_LEAVE_DIALOG })
    .catch(() => {})
  return true
}

// ---------- the page overlay asks ----------

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tabId = sender.tab?.id
  if (tabId === undefined) {
    return false
  }
  if (message?.type === 'ORCA_GET_STATE') {
    const groupId = sender.tab.groupId
    const reply = (group) =>
      respond({
        managed: managed.has(tabId),
        connected: Boolean(port && welcomed),
        control: controls.get(tabId) ?? null,
        group
      })
    if (!managed.has(tabId) || groupId === undefined || groupId < 0) {
      reply(null)
      return false
    }
    void groupTabs(groupId)
      .then((tabIds) => reply(groupIndicator(groupId, tabIds, tabId)))
      .catch(() => reply(null))
    return true
  }
  if (!managed.has(tabId)) {
    return false
  }
  if (message?.type === 'ORCA_STOP') {
    post({ type: 'person.stop', tab: tabId })
  } else if (message?.type === 'ORCA_RESUME') {
    post({ type: 'person.resume', tab: tabId })
  } else if (message?.type === 'ORCA_INPUT') {
    post({ type: 'person.input', tab: tabId })
  } else if (message?.type === 'ORCA_SITE_PERMISSION' && SITE_PERMISSIONS.has(message.permission)) {
    post({ type: 'site.permission', tab: tabId, permission: message.permission })
  } else if (message?.type === 'ORCA_OPEN_BEHIND' && isDebuggableUrl(message.url)) {
    void openBehind(sender.tab, message.url).catch(() => {})
  } else if (message?.type === 'ORCA_OPEN_WORKING_TAB') {
    void openWorkingTab(sender.tab)
  } else if (message?.type === 'ORCA_DISMISS_GROUP' && sender.tab.groupId >= 0) {
    const groupId = sender.tab.groupId
    dismissedGroups.add(groupId)
    void groupTabs(groupId).then((tabIds) => refreshGroupIndicators(groupId, tabIds))
  }
  return false
})

async function openWorkingTab(fromTab) {
  if (!fromTab || fromTab.groupId < 0) {
    return
  }
  const main = workingTabIn(await groupTabs(fromTab.groupId))
  if (main !== null) {
    const tab = await chrome.tabs.update(main, { active: true }).catch(() => null)
    if (tab) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
    }
  }
}

// ---------- lifecycle ----------

chrome.alarms.create('orca-reconnect', { periodInMinutes: 1 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'orca-reconnect' && !port) {
    rejected = null
    void connect()
  }
})
setInterval(() => void dbg.sweepIdle(), 5_000)
chrome.runtime.onStartup.addListener(() => void connect())
chrome.runtime.onInstalled.addListener(() => void connect())
void shortenLegacyGroups()
void restoreManaged().then(() => connect())
