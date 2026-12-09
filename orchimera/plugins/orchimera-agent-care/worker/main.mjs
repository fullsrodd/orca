// orchimera-agent-care: keeps agents moving without a person — resumes turns that ended on a passing
// API error, keeps Claude's feedback survey from eating short replies, and stops orchestration
// workers from waiting on a question nobody will answer.
import { API_ERROR_RESUME_MAX_ATTEMPTS, readNewestTurnOutcome, resumeDelayMs } from './turn-outcome.mjs'
import { transcriptFor } from './transcripts.mjs'
import {
  historyMessages,
  OrcaRuntimeClient
} from '../../../components/dot-bots-bridge/orca-runtime-client.mjs'

const WATCH_INTERVAL_MS = 10_000
// Tools that park a Claude worker on a person; an orchestration worker has nobody to answer.
const PERSON_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

export default async function activate(orca) {
  const dotClient = new OrcaRuntimeClient()
  const dotHome = async () => {
    const bot = await dotClient.findBot('dot')
    return { bot, sessionId: await dotClient.homeChat(bot) }
  }
  orca.panels.handle('dot.quickAsk.read', async () => {
    const { bot, sessionId } = await dotHome()
    const page = await dotClient.history(sessionId, 12)
    return {
      bot: { id: bot.id, name: bot.name },
      busy: page.latestTurn?.turn?.state === 'running',
      messages: historyMessages(page).slice(-6)
    }
  })
  orca.panels.handle('dot.quickAsk.send', async (input) => {
    const text = typeof input?.text === 'string' ? input.text.trim() : ''
    if (!text) throw new Error('質問を入力してください')
    const { sessionId } = await dotHome()
    return dotClient.send(sessionId, text)
  })
  /** terminalId → { agent, sessionId, state, stateStartedAt, workspaceId } */
  const agents = new Map()
  /** terminalId → resume bookkeeping for its newest failed turn */
  const resumes = new Map()
  // Terminals Orca dispatched orchestration work to; filled before any tool hook can need it.
  const workers = new Set()
  const localWorkspaces = new Set()

  orca.hooks.on('agent.launch.before', (event, next) => {
    if (event.agent !== 'claude') {
      return next(event)
    }
    // A one-character reply ("2", "y") is otherwise taken as the survey's answer.
    return next({ ...event, env: { ...event.env, CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' } })
  })

  orca.hooks.on('agent.prompt.before', (event, next) => {
    if (event.inputKind === 'orchestration' && event.terminalId) {
      workers.add(event.terminalId)
    }
    return next(event)
  })

  orca.hooks.on('agent.tool.before', (event, next) => {
    if (event.terminalId && workers.has(event.terminalId) && PERSON_TOOLS.has(event.tool)) {
      return {
        deny:
          'この作業はオーケストレーションの子として動いていて、質問に答える人がいません。' +
          '妥当な仮定を置いて進め、仮定は報告に書いてください。'
      }
    }
    return next(event)
  })

  const refreshWorkspaces = async () => {
    const list = await orca.host.call('workspace.list', {}).catch(() => null)
    const rows = list?.workspaces ?? list?.items ?? []
    localWorkspaces.clear()
    for (const row of rows) {
      const path = String(row.path ?? '')
      // Transcripts of agents on SSH/WSL hosts are files on that host, not here.
      if ((row.hostId === 'local' || row.hostId == null) && !/^(\\\\wsl|\/\/wsl)/i.test(path)) {
        localWorkspaces.add(row.id)
        if (row.workspaceListId) {
          localWorkspaces.add(row.workspaceListId)
        }
      }
    }
  }

  const learnAgent = async (workspaceId, terminalId) => {
    const listed = await orca.host.call('agents.list', { workspaceId }).catch(() => null)
    return listed?.agents?.find((row) => row.terminalId === terminalId)?.agent ?? null
  }

  orca.events.on('agent.status.changed', async (event) => {
    const terminalId = event.terminalId
    if (!terminalId) {
      return
    }
    const known = agents.get(terminalId)
    const workspaceId = event.workspaceListId ?? event.workspaceId ?? null
    const agent = known?.agent ?? (workspaceId ? await learnAgent(event.workspaceId ?? workspaceId, terminalId) : null)
    agents.set(terminalId, {
      agent,
      workspaceId,
      sessionId: event.sessionId ?? known?.sessionId ?? null,
      state: event.state,
      stateStartedAt: event.mainAgent?.stateStartedAt ?? event.receivedAt ?? Date.now()
    })
  })

  const readFailure = async (terminalId, row) => {
    if (!row.sessionId || (row.agent && row.agent !== 'claude' && row.agent !== 'codex')) {
      return null
    }
    if (!row.agent) {
      // An agent Orca did not name yet: its transcript's home tells Claude from Codex.
      row.agent = (await transcriptFor('claude', row.sessionId)) ? 'claude' : (await transcriptFor('codex', row.sessionId)) ? 'codex' : null
      if (!row.agent) {
        return null
      }
    }
    if (row.workspaceId && !localWorkspaces.has(row.workspaceId)) {
      return null
    }
    // Codex sends no Stop hook for a failed turn, so it may still read as working.
    if (row.state === 'waiting' || row.state === 'blocked') {
      return null
    }
    if (row.agent === 'claude' && row.state !== 'done') {
      return null
    }
    const path = await transcriptFor(row.agent, row.sessionId)
    const outcome = path ? await readNewestTurnOutcome(path).catch(() => undefined) : undefined
    if (outcome?.kind === 'answered') {
      // As Codex does per request: an answered turn starts the count over.
      resumes.delete(terminalId)
    }
    return outcome?.kind === 'failed' && outcome.retryClass !== 'final' ? outcome : null
  }

  const bookkeepingFor = (terminalId, failure) => {
    const previous = resumes.get(terminalId)
    if (previous?.turnKey === failure.turnKey) {
      return previous
    }
    const backoffAttempts = previous?.backoffAttempts ?? 0
    const networkAttempts = previous?.networkAttempts ?? 0
    const attempt = (failure.retryClass === 'network' ? networkAttempts : backoffAttempts) + 1
    const entry = {
      backoffAttempts,
      networkAttempts,
      turnKey: failure.turnKey,
      // Chosen once per failure so the jitter does not move between ticks; null = give up.
      delayMs: resumeDelayMs(failure.retryClass, attempt),
      resumed: false,
      gaveUp: false
    }
    resumes.set(terminalId, entry)
    return entry
  }

  const tick = async () => {
    await refreshWorkspaces()
    for (const [terminalId, row] of agents) {
      const failure = await readFailure(terminalId, row)
      if (!failure) {
        continue
      }
      const entry = bookkeepingFor(terminalId, failure)
      if (entry.delayMs === null) {
        if (!entry.gaveUp) {
          entry.gaveUp = true
          await orca.host
            .call('notifications.show', {
              title: 'APIエラーで止まったままです',
              body: `自動再開を${API_ERROR_RESUME_MAX_ATTEMPTS}回試しました。${failure.reason}`
            })
            .catch(() => {})
        }
        continue
      }
      if (entry.resumed || Date.now() - (failure.failedAt ?? row.stateStartedAt) < entry.delayMs) {
        continue
      }
      const network = failure.retryClass === 'network'
      const attempt = (network ? entry.networkAttempts : entry.backoffAttempts) + 1
      const progress = network ? `${attempt}回目・回線の回復待ち` : `${attempt}/${API_ERROR_RESUME_MAX_ATTEMPTS}`
      const text =
        `直前のターンはAPIの一時的なエラー（${failure.reason}）で止まりました。` +
        `止まったところから続けてください。（Orcaによる自動再開 ${progress}）`
      const sent = await orca.host.call('terminal.sendText', { terminalId, text, enter: true }).catch((error) => {
        orca.log(`resume ${terminalId} failed: ${error.message}`)
        return null
      })
      if (!sent?.accepted) {
        continue
      }
      entry.resumed = true
      if (network) {
        entry.networkAttempts = attempt
      } else {
        entry.backoffAttempts = attempt
      }
      orca.log(`resumed ${row.agent} ${terminalId} (${progress}): ${failure.reason}`)
    }
  }

  const seed = await orca.host.call('agents.list', {}).catch(() => null)
  for (const row of seed?.agents ?? []) {
    if (row.terminalId) {
      agents.set(row.terminalId, {
        agent: row.agent,
        workspaceId: null,
        sessionId: row.sessionId ?? null,
        state: row.state,
        stateStartedAt: row.stateStartedAt
      })
    }
  }

  let running = false
  const timer = setInterval(() => {
    if (running) {
      return
    }
    running = true
    tick()
      .catch((error) => orca.log(`tick failed: ${error.message}`))
      .finally(() => {
        running = false
      })
  }, WATCH_INTERVAL_MS)
  orca.log('agent-care started')
  return () => clearInterval(timer)
}
