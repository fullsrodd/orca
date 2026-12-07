// TaskGod「AI実行」の受け口: polls /api/orchimera/inbox, launches runs, reports liveness, opens sessions.
// Port of Orchimera's src/main/taskgod-dispatch. Vocabulary for liveness: live / unverifiable / exited.
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { runOrca, OrcaCliError } from './orca-cli.mjs'
import {
  decidePlacement,
  dispatchWorktreeName,
  followUpPrompt,
  triagePreamble,
  workspaceNativeId
} from './placement.mjs'
import { TaskGodError } from './taskgod-client.mjs'

export const DISPATCH_POLL_MS = 5_000
export const DISPATCH_IDLE_MS = 60_000
const DISPATCH_WATCH_EVERY = 6
const RESUME_READY_TIMEOUT_MS = 90_000
const SESSION_PREFIX = 'orca-terminal:'
const API = '/api/orchimera'
const DESK_DIR = join(homedir(), 'orca-desk')

const handleOf = (session) =>
  session?.startsWith(SESSION_PREFIX) ? session.slice(SESSION_PREFIX.length) || null : null
const isConflict = (error) => error instanceof TaskGodError && error.status === 409
const ignoreConflict = (error) => {
  if (!isConflict(error)) {
    throw error
  }
}

/** First terminal handle a launch/create result names, whatever shape this Orca returns. */
function terminalOf(result) {
  const candidates = [
    result?.terminal?.handle,
    result?.terminalHandle,
    result?.handle,
    result?.outcome?.terminal?.handle,
    result?.outcome?.handle,
    result?.outcome?.terminalHandle,
    result?.agent?.terminal?.handle
  ]
  return candidates.find((value) => typeof value === 'string' && value) ?? null
}

export function createDispatchService({ orca, client, host, hostName, mode }) {
  let ticks = 0
  const inFlight = new Set()

  const post = (path, body) => client.requestAt(API, 'POST', path, { body: { host, ...body } })

  async function snapshot() {
    const repos = (await runOrca(['repo', 'list'])).repos ?? []
    const worktrees = (await runOrca(['worktree', 'list'])).worktrees ?? []
    return { repos, worktrees }
  }

  async function deskWorktree() {
    const saved = (await orca.host.call('storage.get', { key: 'deskWorktreeId' }))?.value
    const { worktrees } = await snapshot()
    if (saved && worktrees.some((w) => w.id === saved)) {
      return saved
    }
    mkdirSync(DESK_DIR, { recursive: true })
    const existing = worktrees.find((w) => w.path === DESK_DIR)
    let id = existing?.id
    if (!id) {
      await runOrca(['repo', 'add', '--path', DESK_DIR, '--kind', 'folder'])
      id = (await snapshot()).worktrees.find((w) => w.path === DESK_DIR)?.id
    }
    if (!id) {
      throw new Error('作業机（~/orca-desk）を Orca に登録できませんでした')
    }
    await orca.host.call('storage.set', { key: 'deskWorktreeId', value: id })
    return id
  }

  async function launchIn(worktreeId, dispatch, prompt) {
    const result = await runOrca(
      ['agent', 'launch', '--agent', dispatch.agent, '--worktree', `id:${worktreeId}`, '--prompt', prompt, '--surface', 'terminal'],
      120_000
    )
    const handle = terminalOf(result)
    if (!handle) {
      throw new Error('エージェントは起動しましたが、端末を確認できませんでした')
    }
    return { worktreeId, handle }
  }

  async function launch(dispatch, placement, preamble = '') {
    const prompt =
      preamble +
      (dispatch.prompt?.trim() || `TaskGod のタスク ${dispatch.task_id}「${dispatch.task_title}」を進めてください。`)
    if (placement.kind === 'newWorktree') {
      const result = await runOrca(
        ['worktree', 'create', '--repo', `id:${placement.repoId}`, '--name', dispatchWorktreeName(dispatch),
          '--agent', dispatch.agent, '--prompt', prompt, '--surface', 'terminal', '--no-parent'],
        300_000
      )
      const worktreeId = result.worktree?.id ?? result.worktreeId ?? null
      const handle = terminalOf(result)
      if (!worktreeId || !handle) {
        throw new Error('新しい作業場所は作りましたが、エージェントの端末を確認できませんでした')
      }
      return { worktreeId, handle }
    }
    if (placement.kind === 'resume') {
      try {
        const resumed = await orca.host.call('agent.resume', {
          workspaceId: placement.worktreeId,
          agent: dispatch.agent,
          sessionId: placement.providerSession.id
        })
        // A prompt typed before the resumed TUI is ready is lost or lands in the shell.
        await runOrca(['terminal', 'wait', '--terminal', resumed.terminalId, '--for', 'tui-idle',
          '--timeout-ms', String(RESUME_READY_TIMEOUT_MS)], RESUME_READY_TIMEOUT_MS + 10_000)
        await runOrca(['terminal', 'send', '--terminal', resumed.terminalId, '--text', followUpPrompt(dispatch), '--enter'])
        return { worktreeId: placement.worktreeId, handle: resumed.terminalId }
      } catch (error) {
        orca.log(`resume failed; starting a fresh session in the same workspace: ${error.message}`)
      }
    }
    return launchIn(placement.worktreeId, dispatch, prompt)
  }

  async function handleDispatch(dispatch) {
    if (inFlight.has(dispatch.id)) {
      return
    }
    const snap = await snapshot()
    const placement = decidePlacement(dispatch, snap, Date.now(), host)
    if (mode() !== 'active') {
      orca.log(`[observe] ${dispatch.id} 「${dispatch.task_title}」→ ${JSON.stringify(placement)}`)
      return
    }
    if (placement.kind === 'wait') {
      return
    }
    const path = `/executions/${encodeURIComponent(dispatch.id)}`
    if (placement.kind === 'fail') {
      await post(`${path}/failed`, { error: placement.error }).catch(ignoreConflict)
      return
    }
    try {
      await post(`${path}/claim`, {})
    } catch (error) {
      if (isConflict(error)) {
        return
      }
      throw error
    }
    inFlight.add(dispatch.id)
    try {
      let launched
      try {
        launched =
          placement.kind === 'triage'
            ? await launch(dispatch, { kind: 'launch', worktreeId: await deskWorktree(), bind: false }, triagePreamble(dispatch))
            : await launch(dispatch, placement)
      } catch (error) {
        await post(`${path}/failed`, { error: `Orca で起動できませんでした: ${error.message}` }).catch(ignoreConflict)
        return
      }
      const session = `${SESSION_PREFIX}${launched.handle}`
      const worktree = (await snapshot()).worktrees.find((w) => w.id === launched.worktreeId)
      const ref = worktree?.instanceId ? workspaceNativeId(worktree.instanceId) : null
      await post(`${path}/started`, {
        host_name: hostName(),
        session,
        run_kind: `${dispatch.agent}-session`,
        workspace: {
          ref,
          name: worktree ? worktree.displayName?.trim() || basename(worktree.path) : null,
          path: worktree?.path ?? null
        }
      })
      orca.log(`started ${dispatch.id} in ${launched.worktreeId} (${session})`)
      const bind = placement.kind === 'newWorktree' || (placement.kind === 'launch' && placement.bind)
      if (ref && bind) {
        await client
          .request('POST', '/place', {
            body: {
              kind: 'bindTo',
              item_id: dispatch.task_id,
              binding: { platform: 'orchimera', native_id: ref },
              reason: 'TaskGod の「AI実行」でこの作業場所を用意して起動したので、このタスクの作業場所として結ぶ',
              material: [{ source: 'taskgod', ref: `execution:${dispatch.id}`, excerpt: dispatch.task_title }],
              confidence: 'high'
            },
            actor: { agent: 'agent:orchimera', session }
          })
          .catch((error) => orca.log(`could not bind the workspace: ${error.message}`))
      }
    } finally {
      inFlight.delete(dispatch.id)
    }
  }

  /** live when this Orca shows the terminal connected; exited only when it says it is not. */
  async function probe(handle) {
    if (!handle) {
      return { verdict: 'unverifiable' }
    }
    try {
      const shown = await runOrca(['terminal', 'show', '--terminal', handle])
      const terminal = shown.terminal ?? shown
      if (terminal.connected === false) {
        return { verdict: 'exited' }
      }
      return { verdict: 'live', terminal }
    } catch (error) {
      // A stale or unknown handle observes nothing about the process: never call it exited.
      return { verdict: 'unverifiable', error: error instanceof OrcaCliError ? error.code : undefined }
    }
  }

  async function needsInput(terminal) {
    const workspaceId = terminal?.worktreeId ?? terminal?.worktree?.id
    if (!workspaceId) {
      return false
    }
    const { agents = [] } = await orca.host.call('agents.list', { workspaceId }).catch(() => ({}))
    const agent = agents.find((a) => a.terminalId === terminal.handle)
    return agent?.state === 'blocked' || agent?.state === 'waiting'
  }

  async function reportLiveness(watch) {
    const reports = []
    for (const row of watch) {
      const result = await probe(handleOf(row.session))
      if (result.verdict === 'exited') {
        reports.push({ id: row.id, verdict: 'exited', summary: 'Orca のターミナルが終了しました。' })
      } else if (result.verdict === 'unverifiable') {
        // Not finding another host's terminal here observes nothing about it.
        if (row.host === host) {
          reports.push({ id: row.id, verdict: 'unverifiable' })
        }
      } else {
        reports.push({ id: row.id, verdict: 'live', needs_input: await needsInput(result.terminal) })
      }
    }
    if (reports.length && mode() === 'active') {
      await post('/liveness', { reports })
    } else if (reports.length) {
      orca.log(`[observe] liveness ${JSON.stringify(reports)}`)
    }
  }

  async function handleOpen(open) {
    const handle = handleOf(open.session)
    const result = await probe(handle)
    let outcome = 'not-found'
    if (open.client === 'mobile') {
      // The person is on the phone: tell them there instead of raising the desktop window.
      const shown = await orca.host.call('notifications.show', {
        title: 'TaskGod のセッション',
        body: result.verdict === 'live' ? 'Orca でこのセッションを開いてください' : 'セッションは終了しています'
      })
      outcome = shown?.delivered ? 'mobile-notified' : 'not-found'
    } else if (result.verdict === 'live') {
      // The person just clicked「セッションを開く」, so moving the window to it is wanted.
      const focused = await orca.host.call('terminal.focus', { terminalId: handle }).catch(() => null)
      outcome = focused?.focused ? 'focused' : 'no-window'
    } else if (open.workspace_ref) {
      const { worktrees } = await snapshot()
      const wt = worktrees.find((w) => w.instanceId && workspaceNativeId(w.instanceId) === open.workspace_ref)
      if (wt) {
        await orca.host.call('workspace.open', { workspaceId: wt.id })
        outcome = 'workspace-opened'
      }
    }
    if (mode() === 'active') {
      await post(`/executions/${encodeURIComponent(open.id)}/opened`, { result: outcome }).catch(ignoreConflict)
    } else {
      orca.log(`[observe] open ${open.id} → ${outcome}`)
    }
  }

  async function tick() {
    if (mode() === 'off' || !(await client.load())) {
      return DISPATCH_IDLE_MS
    }
    const withWatch = ticks % DISPATCH_WATCH_EVERY === 0
    ticks += 1
    const q = new URLSearchParams({ host, name: hostName(), ...(withWatch ? {} : { watch: '0' }) })
    let inbox
    try {
      inbox = (await client.requestAt(API, 'GET', `/inbox?${q}`)) ?? {}
    } catch (error) {
      if (!(error instanceof TaskGodError && error.status === 404)) {
        orca.log(`inbox unavailable: ${error.message}`)
      }
      return DISPATCH_IDLE_MS
    }
    for (const dispatch of inbox.dispatches ?? []) {
      if (dispatch?.id && dispatch?.task_id) {
        await handleDispatch(normalizeDispatch(dispatch)).catch((e) => orca.log(`dispatch ${dispatch.id} failed: ${e.message}`))
      }
    }
    // Opens are the person's own clicks; in observe mode they still belong to the running Orchimera.
    if (mode() === 'active') {
      for (const open of inbox.opens ?? []) {
        await handleOpen(open).catch((e) => orca.log(`open ${open.id} failed: ${e.message}`))
      }
    }
    if (Array.isArray(inbox.watch)) {
      await reportLiveness(inbox.watch).catch((e) => orca.log(`liveness failed: ${e.message}`))
    }
    return DISPATCH_POLL_MS
  }

  return { tick, deskWorktree, snapshot }
}

function normalizeDispatch(row) {
  return {
    ...row,
    task_title: row.task_title?.trim() || 'TaskGod のタスク',
    agent: row.agent === 'codex' ? 'codex' : 'claude',
    task_workspaces: row.task_workspaces ?? [],
    parent_workspaces: row.parent_workspaces ?? [],
    project_workspaces: row.project_workspaces ?? []
  }
}

/** Polls until stopped; each tick awaits the last so a slow TaskGod never stacks requests. */
export function startDispatchLoop(service, log) {
  let stopped = false
  let timer = null
  const run = async () => {
    let delay = DISPATCH_IDLE_MS
    try {
      delay = await service.tick()
    } catch (error) {
      log(`tick failed: ${error.message}`)
    }
    if (!stopped) {
      timer = setTimeout(() => void run(), delay)
    }
  }
  timer = setTimeout(() => void run(), 3_000)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
