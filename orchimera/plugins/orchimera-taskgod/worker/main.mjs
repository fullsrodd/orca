// orchimera-taskgod worker: TaskGod「AI実行」の受け口 and the status bar item that keeps it running.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { createCalendarReader } from './calendar-read.mjs'
import { createCaseLedgerStore } from './case-ledger.mjs'
import { createChathubIdentityVerifier } from './chathub-evidence.mjs'
import { resolveChathubLaunch } from './chathub-launch.mjs'
import { createDeadlineLoop, registerDeadlineCommands } from './deadline-loop.mjs'
import { createDispatchService, startDispatchLoop } from './dispatch.mjs'
import { serveLedger } from './ledger-socket.mjs'
import { createTaskGodClient, readOrchimeraComputerId } from './taskgod-client.mjs'
import { registerLedgerPanel } from './ledger-panel.mjs'
import { registerMobileLedger } from './mobile-ledger.mjs'
import { registerWorkPanel } from './work-panel.mjs'

const MODES = ['off', 'observe', 'active']
const MODE_LABEL = { off: '停止', observe: '見るだけ', active: '実行' }

const OWNER_RETRY_MS = 60_000

/**
 * Runs the worker's resident services only while this worker owns the ledger socket, so a second
 * worker (a second Orca, a half-restarted one) never runs the deadline or dispatch loops twice and
 * never sends a notice twice. claim() → stop the socket (async), or throws a SocketOwnerError;
 * start() → stops the services. When the socket cannot be owned this worker stands by and tries
 * again every retryMs (a live owner that ends leaves the socket to it); on Windows ('unsupported')
 * it stands by for good. If start() throws or returns a promise that rejects, the socket is given
 * back and it stands by again (next try after retryMs). start() may return the stop function or a
 * promise of it. Returns { ready, standby() (null while owning, else { code, message }), stop() }.
 */
export function runWhileOwner({ claim, start, log, retryMs = OWNER_RETRY_MS, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout }) {
  let stopped = false
  let timer = null
  let releaseSocket = null
  let stopServices = null
  let lastCode = null
  let standby = { code: 'starting', message: 'starting' }
  let current = Promise.resolve()
  const later = () => {
    timer = setTimeoutFn(() => void (current = attempt()), retryMs)
  }
  const attempt = async () => {
    timer = null
    let release
    try {
      release = await claim()
    } catch (error) {
      if (stopped) return
      const code = error?.code ?? 'error'
      const retry = code !== 'unsupported'
      standby = { code, message: error?.message ?? String(error) }
      if (code !== lastCode) {
        log(`taskgod worker standing by (${code}): ${error?.message ?? error}; deadline and dispatch loops not started here${retry ? `, trying again every ${retryMs / 1000}s` : ''}`)
        lastCode = code
      }
      if (retry) later()
      return
    }
    if (stopped) {
      await release()
      return
    }
    if (lastCode !== null) log('taskgod worker now owns the ledger socket; starting its loops')
    let stopNext
    try {
      // Sync or async alike: a rejected promise is caught here, never left unhandled.
      stopNext = await start()
    } catch (error) {
      // Never an unhandled rejection: give the socket back and stand by until the next try.
      const message = error instanceof Error ? error.message : String(error)
      standby = { code: 'start-failed', message }
      lastCode = 'start-failed'
      log(`taskgod worker could not start its loops (${message}); socket given back, trying again in ${retryMs / 1000}s`)
      await Promise.resolve(release()).catch(() => {})
      if (!stopped) later()
      return
    }
    // If stop() came while starting, it waits for this attempt and then stops these.
    stopServices = typeof stopNext === 'function' ? stopNext : null
    releaseSocket = release
    standby = null
  }
  current = attempt()
  return {
    ready: current,
    standby: () => standby,
    async stop() {
      stopped = true
      if (timer !== null) clearTimeoutFn(timer)
      await current.catch(() => {})
      const services = stopServices
      const socket = releaseSocket
      stopServices = null
      releaseSocket = null
      try {
        await services?.()
      } catch (error) {
        log(`taskgod worker loops did not stop cleanly: ${error instanceof Error ? error.message : String(error)}`)
      }
      await Promise.resolve(socket?.()).catch(() => {})
    }
  }
}

/**
 * The two deadline commands, registered in activate whatever the ownership (the host keeps only the
 * commands registered by then). loop() → the running deadline loop, or null while standing by;
 * standby() → why not. Standing by, status says so with the reason, and the toggle changes nothing:
 * switching to ringing must settle the steps already passed in the owner's record, which only the
 * owner may write, so a standby toggle could make passed steps ring after a takeover.
 */
export function registerDeadlineCommandsAlways(commands, { loop, standby }) {
  const standbyText = () => {
    const why = standby() ?? { code: 'starting', message: 'starting' }
    return why.code === 'unsupported'
      ? 'この Orca は Windows のため TaskGod の常駐処理（期限通知・受け口）を担当できず、待機しています。'
      : why.code === 'already_owned'
        ? 'この Orca は待機中です。別の Orca が TaskGod の常駐処理（期限通知・受け口）を担当しています。'
        : `この Orca は待機中です（${why.code}）。TaskGod の常駐処理（期限通知・受け口）はここでは動いていません。`
  }
  registerDeadlineCommands(commands, {
    toggleRinging: async () => {
      const running = loop()
      if (running) return running.toggleRinging()
      return `${standbyText()}期限リマインドの切り替えは、担当している Orca で行ってください（ここでは何も変えていません）。`
    },
    status: async () => {
      const running = loop()
      if (running) return running.status()
      const why = standby() ?? { code: 'starting', message: 'starting' }
      return { role: 'standby', reason: why.code, message: standbyText() }
    }
  })
}

function readForcedMode() {
  try {
    const value = readFileSync(join(process.env.ORCHIMERA_HOME || userInfo().homedir, '.orchimera', 'taskgod-mode'), 'utf8').trim()
    return MODES.includes(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Who confirms the owner's identity for received-request notices: the read-only chathub evidence
 * (chathub-evidence.mjs) only when the known chathub definition (~/.claude.json mcpServers.chathub)
 * resolves; otherwise nothing (every message unverified, no notice). The definition existing is
 * not a verification: a message is verified only when its evidence matches. status: what the
 * deadline status shows (the reason only, never the definition).
 */
function receivedRequestIdentity(log) {
  const resolved = resolveChathubLaunch()
  if (!resolved.ok) return { evidence: null, status: { verifier: 'unverified', reason: resolved.reason } }
  return {
    evidence: createChathubIdentityVerifier({ resolveLaunch: () => resolved, log }),
    status: { verifier: 'chathub-evidence', reason: 'chathub_definition_resolved' }
  }
}

/**
 * The plugin host calls activate(orca) only. testOnly.readForcedMode: tests only (so a test run
 * never reads the owner's ~/.orchimera/taskgod-mode); it cannot change the identity verifier.
 */
export default async function activate(orca, testOnly = {}) {
  const client = createTaskGodClient(orca)
  // The「このワークスペースの仕事」panel's request (read-only; reads only when an open panel asks).
  registerWorkPanel(orca, client)
  registerLedgerPanel(orca, client)
  registerMobileLedger(orca, client)
  // The cutover/rollback scripts write ~/.orchimera/taskgod-mode so exactly one app runs TaskGod
  // work; until then the running Orchimera owns runs and this one only watches.
  const forced = Object.hasOwn(testOnly, 'readForcedMode') && typeof testOnly.readForcedMode === 'function' ? testOnly.readForcedMode() : readForcedMode()
  let mode = forced ?? (await orca.host.call('storage.get', { key: 'mode' }))?.value
  if (!MODES.includes(mode)) {
    mode = 'observe'
  }

  // Orchimera's id wins so TaskGod keeps one host for this computer across the migration.
  let computerId =
    readOrchimeraComputerId() ?? (await orca.host.call('storage.get', { key: 'computerId' }))?.value
  if (!computerId) {
    computerId = randomUUID()
  }
  await orca.host.call('storage.set', { key: 'computerId', value: computerId })
  const host = `orchimera:${computerId}`

  const showStatus = async () => {
    const connected = Boolean(await client.load().catch(() => null))
    await orca.host
      .call('statusBar.update', {
        id: 'taskgod-status',
        text: `TaskGod: ${connected ? MODE_LABEL[mode] : '未接続'}`,
        tone: !connected ? 'warning' : mode === 'active' ? 'success' : 'neutral',
        tooltip: `TaskGod の「AI実行」の受け口（${host}）`
      })
      .catch((error) => orca.log(`statusBar.update failed: ${error.message}`))
  }

  const service = createDispatchService({ orca, client, host, hostName: () => hostname(), mode: () => mode })

  orca.commands.register('taskgod.cycleMode', async () => {
    mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length]
    await orca.host.call('storage.set', { key: 'mode', value: mode })
    await showStatus()
    return `TaskGod の受け口: ${MODE_LABEL[mode]}`
  })
  orca.commands.register('taskgod.status', async () => {
    const config = await client.load().catch(() => null)
    return JSON.stringify({ host, mode, api: config?.api ?? null }, null, 2)
  })

  orca.log(`taskgod receiver ${host} mode=${mode}`)
  await showStatus()
  // The mail/chat case ledger the dot Bot submits to (dot_cases_submit), in this plugin's storage.
  const cases = createCaseLedgerStore({
    get: async (key) => (await orca.host.call('storage.get', { key }))?.value ?? null,
    set: (key, value) => orca.host.call('storage.set', { key, value })
  })
  // Only the worker that owns the ledger socket runs the loops (see runWhileOwner); the commands are
  // registered here either way and answer as owner or as standby.
  let runningDeadlines = null
  let owner = null
  registerDeadlineCommandsAlways(orca.commands, { loop: () => runningDeadlines, standby: () => owner?.standby() ?? null })
  owner = runWhileOwner({
    claim: () => serveLedger(orca, client, { cases }),
    log: (message) => orca.log(message),
    start: () => {
      // Resolved when this worker becomes the owner; see receivedRequestIdentity.
      const identity = receivedRequestIdentity((message) => orca.log(message))
      orca.log(`received-request identity: ${identity.status.verifier} (${identity.status.reason})`)
      // Deadline reminders run whenever TaskGod is connected, whatever the receiver mode; the calendar
      // notices run with the mcp-google OAuth files (unavailable, and reported once, without them).
      const deadlines = createDeadlineLoop({
        ...(identity.evidence ? { identityEvidence: identity.evidence } : {}),
        client,
        calendar: createCalendarReader(),
        storage: {
          get: async (key) => (await orca.host.call('storage.get', { key }))?.value ?? null,
          set: (key, value) => orca.host.call('storage.set', { key, value })
        },
        notify: ({ title, text }) => orca.host.call('notifications.show', { title, body: text }),
        log: (message) => orca.log(message)
      })
      const stopLoop = startDispatchLoop(service, (message) => orca.log(message))
      try {
        deadlines.start()
      } catch (error) {
        // runWhileOwner logs it, gives the socket back and stands by.
        stopLoop()
        throw error
      }
      // The deadline status also says which identity check received-request uses, and why.
      runningDeadlines = {
        toggleRinging: () => deadlines.toggleRinging(),
        status: async () => ({ ...(await deadlines.status()), receivedRequestIdentity: identity.status })
      }
      return () => {
        runningDeadlines = null
        deadlines.stop()
        stopLoop()
      }
    }
  })
  await owner.ready
  return () => owner.stop()
}
