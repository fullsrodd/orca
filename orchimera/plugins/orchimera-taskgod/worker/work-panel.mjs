// The right-sidebar panel「このワークスペースの仕事」: what the worker reads for it. Read-only: it reads
// TaskGod's `/context` (platform=orchimera, native_id of the focused workspace) and `/overview`, and
// answers the panel with plain strings only. No answer, revoke, confirm or place is offered here
// (those are the owner's own acts, and the panel cannot yet prove that a press came from the owner).
// Nothing is read until an open panel asks (`work.read`); there is no polling and no cache.
// The token never reaches the panel: no error text is passed on (only fixed reasons and codes), and
// the answer carries no config.
import { runOrca } from './orca-cli.mjs'
import { isSameWorktree, workspaceNativeId } from './placement.mjs'
import { TaskGodError } from './taskgod-client.mjs'

/** The one request the panel sends (orca.panels.handle / plugin.request). */
export const WORK_PANEL_REQUEST = 'work.read'

/** What the panel shows above everything: the scope is the workspace, never one session. */
export const WORK_PANEL_SCOPE = 'ワークスペースに結び付く仕事のみ（セッションごとの仕事は未対応）'

const WORK_STATE_LABEL = {
  proposed: '提案',
  open: '未着手',
  active: '進行中',
  waiting: '待ち',
  done: '完了',
  cancelled: '中止',
  rejected: '却下'
}
const RUN_STATE_LABEL = {
  queued: '起動待ち',
  running: '実行中',
  needsInput: '入力待ち',
  succeeded: '実行終了',
  failed: '失敗',
  stopped: '停止',
  unknown: '状態不明'
}
const CLOSED = new Set(['done', 'cancelled', 'rejected'])

const LIMIT = { title: 300, text: 1000, reason: 300, asks: 10, runs: 3, upcoming: 5, related: 10, walk: 500 }

/** The same nativeId the ledger socket uses (`workspace:<instanceId>` from `orca worktree list`). */
export async function workspaceNativeIdOf(workspaceId, run = runOrca) {
  const { worktrees = [] } = await run(['worktree', 'list'])
  const wt = worktrees.find((w) => isSameWorktree(w, workspaceId))
  if (!wt?.instanceId) {
    throw new Error(`この workspace（${workspaceId}）を Orca の一覧で見つけられません`)
  }
  return workspaceNativeId(wt.instanceId)
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value, max = LIMIT.text) => (typeof value === 'string' ? value.slice(0, max) : '')
/** A table lookup that answers only its own keys (never `constructor`, `__proto__`, …). */
const own = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined)
const stateLabel = (state) => own(WORK_STATE_LABEL, state) ?? (typeof state === 'string' ? state.slice(0, 40) : '不明')

function formatWhen(value) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return text(value, 40)
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  // A date-only value is a calendar day (parsed as UTC midnight): shown as that day, in any zone.
  return new Intl.DateTimeFormat('ja-JP', dateOnly ? { month: 'numeric', day: 'numeric', timeZone: 'UTC' } : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}

/** A context answer is usable only with its items list and the way it matched. */
function validContext(body) {
  return (
    isObject(body) &&
    Array.isArray(body.items) &&
    body.items.every((item) => isObject(item) && typeof item.id === 'string' && typeof item.title === 'string') &&
    (body.boundItemIds === undefined || Array.isArray(body.boundItemIds)) &&
    typeof body.matchedBy === 'string'
  )
}

function validOverview(body) {
  return (
    isObject(body) &&
    isObject(body.graph) &&
    isObject(body.graph.nodes) &&
    (body.graph.children === undefined || isObject(body.graph.children)) &&
    isObject(body.attention) &&
    Array.isArray(body.attention.asks)
  )
}

/** The focus item and everything under it in the overview graph (bounded; cycles tolerated). */
function subtree(overview, rootId) {
  const seen = new Set()
  const pending = [rootId]
  while (pending.length && seen.size < LIMIT.walk) {
    const id = pending.pop()
    if (typeof id !== 'string' || seen.has(id)) continue
    seen.add(id)
    const children = isObject(overview.graph.children) ? own(overview.graph.children, id) : undefined
    if (Array.isArray(children)) pending.push(...children)
  }
  return seen
}

function upcomingOf(entries, now) {
  const rows = []
  for (const { title, state, due, plannedStart } of entries) {
    if (CLOSED.has(state)) continue
    for (const [kind, value] of [['期限', due], ['開始予定', plannedStart]]) {
      if (typeof value !== 'string' || !value) continue
      const at = new Date(value).valueOf()
      if (Number.isNaN(at)) continue
      rows.push({ at, title: text(title, LIMIT.title), kind, when: formatWhen(value), overdue: kind === '期限' && at < now })
    }
  }
  return rows
    .sort((a, b) => a.at - b.at)
    .slice(0, LIMIT.upcoming)
    .map(({ at, ...row }) => row)
}

/**
 * A TaskGod read error → the panel kind, a fixed reason and a code. No error text is passed on
 * (an error body or message may carry the token in any form: encoded, partial, …), only the HTTP
 * status as a number. TaskGodError with an HTTP status: TaskGod answered and refused; 'unconfigured':
 * no connection set; anything else (fetch failed, timeout): TaskGod could not be reached.
 */
function classify(error, what) {
  // The client's own 'unconfigured' (status 0); a code in a TaskGod answer body is not trusted.
  if (error instanceof TaskGodError && error.status === 0 && error.code === 'unconfigured') {
    return { kind: 'unconfigured', code: 'taskgod_unconfigured', reason: UNCONFIGURED_REASON }
  }
  if (error instanceof TaskGodError && Number.isInteger(error.status) && error.status > 0) {
    const status = Math.min(Math.max(error.status, 100), 599)
    const why = status === 401 ? 'トークンが無効です' : `TaskGod が HTTP ${status} を返しました`
    return { kind: 'failed', code: `taskgod_http_${status}`, reason: `TaskGod の${what}の読み取りに失敗しました（${why}）` }
  }
  return { kind: 'unreachable', code: 'taskgod_unreachable', reason: `TaskGod に接続できません（${what}を読めませんでした）` }
}

const UNCONFIGURED_REASON = 'TaskGod の接続が未設定です（このプラグインの保存領域にも、旧 Orchimera の設定にもありません）'

function buildWork(context, overview, now) {
  const items = context.items
  const focus = items.find((item) => item.id === context.focusItemId) ?? items[0]
  const bound = Array.isArray(context.boundItemIds) ? context.boundItemIds.filter((id) => typeof id === 'string') : []
  const asks = []
  for (const ask of Array.isArray(focus.asks) ? focus.asks : []) {
    if (!isObject(ask) || ask.answer || typeof ask.question !== 'string') continue
    asks.push({
      work: text(focus.title, LIMIT.title),
      question: text(ask.question),
      options: Array.isArray(ask.options) ? ask.options.filter(isObject).map((o) => text(o.label, 100)).filter(Boolean).slice(0, 6) : []
    })
  }
  const entries = [{ title: focus.title, state: focus.state, due: focus.due, plannedStart: focus.plannedStart }]
  let overviewPart = null
  if (overview?.ok) {
    const under = subtree(overview.body, focus.id)
    const nodes = overview.body.graph.nodes
    for (const id of under) {
      const node = own(nodes, id)
      if (id === focus.id || !isObject(node) || node.deleted) continue
      entries.push({ title: node.title, state: node.state, due: node.due, plannedStart: node.plannedStart })
    }
    const askedIds = new Set(asks.map((a) => a.question))
    for (const ask of overview.body.attention.asks) {
      if (!isObject(ask) || !under.has(ask.workId) || typeof ask.question !== 'string' || askedIds.has(ask.question)) continue
      askedIds.add(ask.question)
      asks.push({ work: text(own(nodes, ask.workId)?.title, LIMIT.title), question: text(ask.question), options: [] })
    }
    overviewPart = { kind: 'ok', compiledAt: typeof overview.body.compiledAt === 'string' ? formatWhen(overview.body.compiledAt) : null }
  } else if (overview) {
    overviewPart = { kind: overview.kind, code: overview.code, reason: overview.reason }
  }
  const runs = (Array.isArray(focus.executions) ? focus.executions : [])
    .filter(isObject)
    .slice(-LIMIT.runs)
    .reverse()
    .map((run) => ({
      state: own(RUN_STATE_LABEL, run.state) ?? '状態不明',
      runKind: text(run.runKind, 60),
      startedAt: typeof run.startedAt === 'string' ? formatWhen(run.startedAt) : null,
      summary: text(run.summary, 300),
      error: text(run.error, 300)
    }))
  const related = bound
    .filter((id) => id !== focus.id)
    .map((id) => items.find((item) => item.id === id))
    .filter(Boolean)
    .slice(0, LIMIT.related)
    .map((item) => ({ title: text(item.title, LIMIT.title), state: stateLabel(item.state) }))
  return {
    title: text(focus.title, LIMIT.title),
    state: stateLabel(focus.state),
    description: text(focus.description, 600),
    openAsks: typeof focus.openAsks === 'number' ? focus.openAsks : asks.length,
    asks: asks.slice(0, LIMIT.asks),
    upcoming: upcomingOf(entries, now),
    runs,
    related,
    overview: overviewPart
  }
}

/**
 * The reader behind the panel. readContext(): the focused workspace (host `workspace.readContext`);
 * nativeIdOf(workspaceId); client: taskgod-client (load, request). Returns the panel's view model:
 * { kind, scope, workspace, reason?, work?, readAt }, every string plain text.
 */
export function createWorkPanelReader({ readContext, nativeIdOf = workspaceNativeIdOf, client, now = Date.now }) {
  let inFlight = null

  async function readOnce() {
    const base = { scope: WORK_PANEL_SCOPE, sessionScope: 'unsupported', readAt: new Date(now()).toISOString() }
    let ctx
    try {
      ctx = await readContext()
    } catch (error) {
      return { ...base, kind: 'failed', code: 'workspace_context_failed', workspace: null, reason: '今のワークスペースを Orca から読めません' }
    }
    if (!isObject(ctx) || typeof ctx.workspaceId !== 'string' || !ctx.workspaceId) {
      return { ...base, kind: 'noWorkspace', code: 'no_workspace', workspace: null, reason: 'ワークスペースが選ばれていません（Orca で作業場所を開くと、その仕事を表示します）' }
    }
    const workspace = { name: text(ctx.displayName, LIMIT.title), branch: text(ctx.branch, LIMIT.title) }
    let config = null
    try {
      config = await client.load()
    } catch (error) {
      return { ...base, kind: 'failed', code: 'taskgod_config_failed', workspace, reason: 'TaskGod の接続設定を読めません' }
    }
    if (!config) {
      return { ...base, kind: 'unconfigured', code: 'taskgod_unconfigured', workspace, reason: UNCONFIGURED_REASON }
    }
    let nativeId
    try {
      nativeId = await nativeIdOf(ctx.workspaceId)
    } catch (error) {
      return { ...base, kind: 'failed', code: 'native_id_failed', workspace, reason: 'このワークスペースの台帳上の名前を求められません（Orca の一覧に見つからないか、一覧を読めません）' }
    }
    let context
    try {
      context = await client.request('GET', `/context?${new URLSearchParams({ platform: 'orchimera', native_id: nativeId })}`)
    } catch (error) {
      return { ...base, workspace, ...classify(error, '仕事の文脈（/context）') }
    }
    if (!validContext(context)) {
      return { ...base, kind: 'invalid', code: 'context_invalid', workspace, reason: 'TaskGod の /context の応答の形が想定と違います（表示しません）' }
    }
    const boundIds = Array.isArray(context.boundItemIds) ? context.boundItemIds : []
    // Only a binding of this workspace counts (an allow-list): any other matchedBy is not this workspace's work.
    if (context.matchedBy !== 'binding' || context.items.length === 0 || boundIds.length === 0) {
      return {
        ...base,
        kind: 'unbound',
        code: 'unbound',
        workspace,
        reason: 'このワークスペースは、まだ台帳のどの仕事にも結び付いていません。名前からは推測せず、TaskGod に記録された結び付きだけを表示します。'
      }
    }
    // The overview only when there is a work to show it for; its failure keeps the context shown.
    let overview
    try {
      const body = await client.request('GET', '/overview')
      overview = validOverview(body)
        ? { ok: true, body }
        : { ok: false, kind: 'invalid', code: 'overview_invalid', reason: 'TaskGod の /overview の応答の形が想定と違います（予定と確認待ちは仕事そのものの分だけ）' }
    } catch (error) {
      const { kind, code, reason } = classify(error, '全体（/overview）')
      overview = { ok: false, kind, code, reason }
    }
    return { ...base, kind: 'bound', workspace, work: buildWork(context, overview, now()) }
  }

  return {
    /** Concurrent asks share one read; each new ask after it settles reads again. */
    read() {
      if (!inFlight) {
        inFlight = readOnce().finally(() => {
          inFlight = null
        })
      }
      return inFlight
    }
  }
}

/** Registers the panel's request on the worker. Returns the reader (tests), or null on a host without panels. */
export function registerWorkPanel(orca, client, options = {}) {
  if (typeof orca.panels?.handle !== 'function') {
    return null
  }
  const reader = createWorkPanelReader({
    readContext: () => orca.host.call('workspace.readContext', {}),
    client,
    ...options
  })
  // The panel's input is ignored: the worker decides which workspace, from the host.
  orca.panels.handle(WORK_PANEL_REQUEST, () => reader.read())
  return reader
}
