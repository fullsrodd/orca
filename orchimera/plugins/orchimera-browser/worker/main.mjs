// Plugin worker: owns what only the host API can do (notifications, status bar) for the MCP servers,
// and the relay to the person's own Chrome (the Orchimera extension through native messaging).
import { registerRequestsPanel } from './requests-panel.mjs'
import { registerChromeViewPanel } from './chrome-view-panel.mjs'
import { MacRelay, macProbes } from './computer/mac-relay.mjs'
import { runOrca } from './orca-cli.mjs'
import { spawn } from 'node:child_process'
import { acquireSocketOwners } from '../shared/socket-owner.mjs'
import { chromeRelaySocketPath, ensureWorkerSocketDir, workerSocketPath } from '../shared/socket-path.mjs'
import { ChromeRelayService } from './chrome/service.mjs'
import { ChromeCommands } from './chrome/commands.mjs'
import { wireProductionSites } from './chrome/production-sites.mjs'
import { writeLauncher } from './chrome/install.mjs'
import { builtInControlPath, isStopped, readBuiltInControl, registerBuiltInControl } from './built-in-control.mjs'
import { PAGE_WORKTREES_FILE } from './chrome/page-worktrees.mjs'
import { dirname, join } from 'node:path'

const CHROME_METHODS = new Set([
  'status', 'pages', 'open', 'claim', 'navigate', 'back', 'snapshot', 'screenshot', 'click', 'fill',
  'type', 'select', 'check', 'scroll', 'press', 'wait', 'close', 'handoff'
])

/** Line-JSON connection handler: one request per line, one reply line each, in any order. */
function lineConnection(handle) {
  return (socket) => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      buffer += chunk
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        void (async () => {
          let reply
          try {
            reply = await handle(JSON.parse(line))
          } catch (error) {
            reply = { ok: false, error: error instanceof Error ? error.message : String(error), code: error?.code }
          }
          if (!socket.destroyed) socket.write(`${JSON.stringify(reply)}\n`)
        })()
      }
    })
    socket.on('error', () => {})
  }
}

// The host awaits activate() and, on shutdown, calls the named deactivate() export.
let teardown = null

export async function deactivate() {
  const run = teardown
  teardown = null
  if (run) await run()
}

/**
 * The status bar's "本人待ち" pages: alerted once, cleared per page when its wait ends.
 * builtInStopped(): whether the built-in browser's AI actions are stopped (shown first).
 */
export function handoffStatus(orca, isConnected, builtInStopped = () => false, extraAttention = () => []) {
  const handing = new Map()
  const showStatus = async () => {
    // The お願い panel reads again on this post; a panel that is not open ignores it.
    try {
      orca.panels?.post?.('requests.changed')
    } catch (error) {
      orca.log(`panels.post failed: ${error.message}`)
    }
    const count = handing.size + extraAttention().length
    const chrome = isConnected()
    const stopped = builtInStopped()
    const base = count ? `Requests ${count}` : chrome ? 'Requests・Chrome' : 'Requests'
    const tooltip = count ? [...handing.values()].map((row) => row.reason).join('\n') : chrome ? '本人の Chrome とつながっています' : 'Orchimera ブラウザ道具（Chrome 未接続）'
    await orca.host
      .call('statusBar.update', {
        id: 'browser-status',
        text: stopped ? (count ? `ブラウザ: 内蔵AI停止中・本人待ち ${count}` : 'ブラウザ: 内蔵AI停止中') : base,
        tone: count || stopped ? 'warning' : 'neutral',
        tooltip: stopped ? `内蔵ブラウザのAI操作は止まっています（〈AIに戻す〉で再開）。\n${tooltip}` : tooltip
      })
      .catch((error) => orca.log(`statusBar.update failed: ${error.message}`))
  }
  return {
    showStatus,
    /** The person's open requests, oldest first, for the お願い panel. */
    list: () =>
      [...handing.entries()]
        .map(([pageId, row]) => ({ pageId, ...row }))
        .sort((a, b) => a.since - b.since),
    notify: async (pageId, reason, worktreeId) => {
      handing.set(pageId, { reason, worktreeId: worktreeId ?? null, since: Date.now() })
      await showStatus()
      const shown = await orca.host
        .call('notifications.show', { title: 'ブラウザで操作をお願いします', body: reason })
        .catch((error) => ({ error: error.message }))
      orca.log(`handoff ${pageId}: notified ${JSON.stringify(shown)}`)
    },
    // Back in the bar with no second notification.
    waiting: async (pageId, reason, worktreeId) => {
      const current = handing.get(pageId)
      if (current?.reason === reason) return
      handing.set(pageId, { reason, worktreeId: worktreeId ?? current?.worktreeId ?? null, since: current?.since ?? Date.now() })
      await showStatus()
    },
    end: async (pageId) => {
      if (handing.delete(pageId)) await showStatus()
    }
  }
}

// `deps` lets a test swap the production-site timer and the launcher writer.
export default async function activate(orca, deps = {}) {
  const wireSites = deps.wireProductionSites ?? wireProductionSites
  const writeChromeLauncher = deps.writeLauncher ?? writeLauncher
  // The person's stop for the built-in browser: one state file in this profile (built-in-control.mjs).
  const controlPath = deps.builtInControlPath !== undefined ? deps.builtInControlPath : builtInControlPath(process.env)
  const builtInStopped = () => isStopped(readBuiltInControl(controlPath))
  // Tab ↔ workspace links kept next to it (page-worktrees.mjs); null keeps them in memory only.
  const worktreesPath = deps.pageWorktreesPath !== undefined ? deps.pageWorktreesPath : controlPath ? join(dirname(controlPath), PAGE_WORKTREES_FILE) : null
  let macAttention = () => []
  const status = handoffStatus(orca, () => service.isConnected(), builtInStopped, () => macAttention())
  const { showStatus, notify: notifyHandoff, end: endHandoff } = status
  const groupNames = new Map()

  const production = wireSites({ getService: () => service, log: (m) => orca.log(m) })
  const service = new ChromeRelayService({ log: (m) => orca.log(m), isProduction: (url) => commands.gate.isProduction(url) })
  const commands = new ChromeCommands({
    service,
    productionSites: production.sites,
    pageWorktreesPath: worktreesPath,
    announce: ({ pageId, reason, worktreeId }) => void notifyHandoff(pageId, `${reason}（Chrome）`, worktreeId),
    settled: (pageId) => void endHandoff(pageId),
    waitEnded: (pageId) => void endHandoff(pageId),
    waiting: ({ pageId, reason, worktreeId }) => void status.waiting(pageId, `${reason}（Chrome）`, worktreeId),
    // The workspace's name titles its Chrome tab group, as in Orchimera.
    groupLabel: async (worktreeId) => {
      if (!groupNames.has(worktreeId)) {
        const { workspaces = [] } = await orca.host.call('workspace.list', {})
        for (const w of workspaces) groupNames.set(w.id, (w.name || w.branch || '').slice(0, 40))
      }
      return groupNames.get(worktreeId) || undefined
    }
  })
  const storedProfileNames = await orca.host
    .call('storage.get', { key: 'chromeProfileNames' })
    .then((row) => (row?.value && typeof row.value === 'object' ? row.value : {}))
    .catch(() => ({}))
  service.subscribe({
    pagesChanged: () => {
      for (const [profileKey, name] of Object.entries(storedProfileNames)) {
        if (typeof name === 'string') service.setProfileName(profileKey, name)
      }
    }
  })
  orca.panels.handle('chrome.settings.read', async () => {
    const profiles = service.status().profiles
    const lendable = []
    for (const profile of profiles) {
      const connection = service.connectionOf(profile.profileKey)
      const reply = await connection?.request({ op: 'tabs.listLendable' }).catch(() => null)
      for (const tab of reply?.tabs ?? []) lendable.push({ ...tab, profileKey: profile.profileKey })
    }
    return { connected: service.isConnected(), profiles, lendable }
  })
  orca.panels.handle('chrome.settings.rename', async (input) => {
    const profileKey = typeof input?.profileKey === 'string' ? input.profileKey : ''
    const name = typeof input?.name === 'string' ? input.name.trim().slice(0, 80) : ''
    if (!profileKey || !service.connectionOf(profileKey)) throw new Error('Chromeプロファイルが見つかりません')
    if (name) storedProfileNames[profileKey] = name
    else delete storedProfileNames[profileKey]
    service.setProfileName(profileKey, name)
    await orca.host.call('storage.set', { key: 'chromeProfileNames', value: storedProfileNames })
    return { ok: true }
  })
  orca.panels.handle('chrome.settings.lend', async (input) => {
    const profileKey = typeof input?.profileKey === 'string' ? input.profileKey : ''
    const tab = Number(input?.tab)
    if (!Number.isInteger(tab)) throw new Error('タブが不正です')
    const connection = service.connectionOf(profileKey)
    if (!connection) throw new Error('Chromeとつながっていません')
    return connection.request({ op: 'tab.lend', tab })
  })
  service.subscribe({ pagesChanged: () => void showStatus() })
  registerRequestsPanel(orca, status, () => macRelay.attention())
  registerChromeViewPanel(orca, { commands, service })
  const macRelay = registerMacRelay(orca, deps.macRelay)
  macAttention = () => macRelay.attention()
  production.start()
  if (orca.commands?.register) {
    registerBuiltInControl(orca, { path: controlPath, onChange: showStatus })
  } else {
    orca.log('commands API missing: the built-in browser stop commands are not registered')
  }

  const handlers = {
    ping: async () => ({ ok: true, chrome: service.isConnected() }),
    // The MCP's computer_handoff: waits (up to 10 minutes) for the person to hand the app back.
    'computer-handoff': async ({ app, reason, kind, worktreeId }) => {
      if (typeof app !== 'string' || !app.trim()) return { ok: false, error: 'app is required' }
      return { ok: true, result: await macRelay.handoff({ app, reason, kind, worktreeId }) }
    },
    handoff: async ({ pageId, reason, worktreeId }) => {
      await notifyHandoff(pageId, reason, typeof worktreeId === 'string' ? worktreeId : undefined)
      return { ok: true }
    },
    'handoff-end': async ({ pageId }) => {
      await endHandoff(pageId)
      return { ok: true }
    },
    chrome: async ({ method, params }) => {
      if (!CHROME_METHODS.has(method)) {
        return { ok: false, error: `unknown chrome method ${method}` }
      }
      try {
        return { ok: true, result: await commands[method](params ?? {}) }
      } catch (error) {
        return { ok: false, code: error?.code ?? 'browser_error', error: error instanceof Error ? error.message : String(error) }
      }
    }
  }

  let stopping = false
  let owned = null
  const releaseOwned = async () => {
    const current = owned
    owned = null
    if (current) await current.release()
  }
  const stopSelf = () => {
    stopping = true
    production.stop()
    service.stop()
  }

  ensureWorkerSocketDir()
  const socketPath = workerSocketPath()
  const relayPath = chromeRelaySocketPath()
  // Sockets are claimed without displacing a live worker; a failed start unwinds all of it.
  let started = null
  teardown = async () => {
    stopSelf()
    await started?.catch(() => {})
    await releaseOwned()
  }
  started = acquireSocketOwners([
    {
      path: socketPath,
      onConnection: lineConnection(async (request) => {
        const handler = handlers[request.op]
        return handler ? handler(request) : { ok: false, error: `unknown op ${request.op}` }
      })
    },
    // The extension's door: Chrome → launcher → native-host/host.mjs → this socket.
    { path: relayPath, onConnection: (socket) => service.accept(socket) }
  ]).then((claimed) => {
    owned = claimed
  })
  try {
    await started
  } catch (error) {
    teardown = null
    stopSelf()
    await releaseOwned()
    orca.log(`worker start refused: ${error.message}`)
    throw error
  }
  if (stopping) return releaseOwned()
  orca.log(`listening on ${socketPath}`)
  orca.log(`chrome relay on ${relayPath}`)
  try {
    // Harmless before cutover: Chrome reads it only once its host JSON points here.
    const launcher = writeChromeLauncher({ nodeBinary: process.execPath })
    orca.log(`chrome launcher ${launcher.path}${launcher.changed ? ' written' : ''} (node ${process.execPath})`)
  } catch (error) {
    orca.log(`chrome launcher not written: ${error.message}`)
  }
  void showStatus()
}

const RELAY_ON = 'computer.relay.on'
const RELAY_OFF = 'computer.relay.off'

/** The Mac-app relay: the person's switch (plugin storage), the phone's handlers and the agent gate. */
function registerMacRelay(orca, overrides = {}) {
  let enabled = false
  let caffeinate = null
  const relay = new MacRelay({
    runOrca,
    probes: macProbes,
    enabled: () => enabled,
    // Keeps the Mac from idle-sleeping while an app waits for the person; ends with the last handoff.
    awake: (on) => {
      if (on && !caffeinate) {
        caffeinate = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
        caffeinate.on('exit', () => (caffeinate = null))
      } else if (!on && caffeinate) {
        caffeinate.kill()
        caffeinate = null
      }
    },
    notify: (title, body) => orca.host.call('notifications.show', { title, body }).catch(() => {}),
    ...overrides
  })
  void orca.host
    .call('storage.get', { key: 'macRelayEnabled' })
    .then((stored) => (enabled = stored?.value === true))
    .catch(() => {})
  const setEnabled = async (value) => {
    enabled = value
    await orca.host.call('storage.set', { key: 'macRelayEnabled', value }).catch(() => {})
    await orca.host
      .call('notifications.show', {
        title: value ? 'スマホから Mac のアプリを操作できます' : 'Mac のアプリ中継を切りました',
        body: value ? 'AI が渡したアプリと、AI が使っているアプリをスマホで見て操作できます。' : 'スマホからは Mac のアプリを見られません。'
      })
      .catch(() => {})
  }
  if (orca.commands?.register) {
    orca.commands.register(RELAY_ON, () => setEnabled(true))
    orca.commands.register(RELAY_OFF, () => setEnabled(false))
  }
  orca.panels.handle('mobile.computer.windowcast', (input) => relay.windowcast(String(input?.targetId ?? ''), input ?? {}))
  orca.panels.handle('mobile.computer.control', (input) => {
    const action = input?.action
    return relay.control(String(input?.targetId ?? ''), action === 'pause' || action === 'resume' ? action : 'read')
  })
  orca.panels.handle('mobile.computer.input', (input) => relay.input(String(input?.targetId ?? ''), input?.input))
  orca.hooks?.on('agent.tool.before', async (event, next) => (await relay.gateAgentTool(event)) ?? next(event))
  return relay
}

