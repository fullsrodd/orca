/** TaskGod の共通台帳を Orchimera の画面から使うときの型。 */
export type LedgerIpcResult<T> = { ok: true; value: T } | { ok: false; error: string; code: string }

export const LEDGER_VIEWER_TABS = ['tree', 'deps', 'time', 'attention', 'issues'] as const
export type LedgerViewerTab = (typeof LEDGER_VIEWER_TABS)[number]
export type LedgerViewerState = {
  version: 1
  tab?: LedgerViewerTab
  selected?: string
  query?: string
  hideDone?: boolean
  open?: string[]
  scroll?: number
}
export type LedgerViewerOptions = {
  tab?: LedgerViewerTab
  item?: string
  state?: LedgerViewerState
}
export type LedgerConnectionStatus =
  | { ok: true; api: string; checkedAt: number }
  | { ok: false; error: string; api?: string; checkedAt: number }
export type LedgerConnectionInput = { api: string; token?: string }
export type LedgerCompletionKind = 'mergeAndCleanUp' | 'closeSession' | 'closeWorkspace'

/** 画面から本人が選べる状態。`proposed` はAIの提案なので本人が選ぶ先ではない。 */
export const LEDGER_SETTABLE_STATES = [
  'open',
  'active',
  'waiting',
  'done',
  'cancelled',
  'rejected'
] as const
export type LedgerSettableState = (typeof LEDGER_SETTABLE_STATES)[number]

/** 仕事の「いつやるか」。日時はISO、日付は YYYY-MM-DD。 */
export type LedgerSchedule = {
  due?: string
  plannedStart?: string
  days: { date: string; minutes?: number }[]
  blocks: { id: string; start: string; end: string; state: string; note?: string }[]
}
/** `null` は外す、未指定は変えない。 */
export type LedgerDatesInput = { due?: string | null; plannedStart?: string | null }

/** 台帳の仕事に結ばれた workspace 1つ分。nativeId は `workspace:<instanceId>`。 */
export type LedgerWorkspaceSummary = {
  nativeId: string
  itemId: string
  title: string
  state: string
  openAsks: number
}

export type LedgerExecutionSummary = {
  id: string
  attempt: number
  runKind: string
  agent: string
  session?: string
  startedAt?: string
  endedAt?: string
  state: 'queued' | 'running' | 'needsInput' | 'succeeded' | 'failed' | 'stopped' | 'unknown'
  summary?: string
  error?: string
  runner?: string
  host?: string
}

export type LedgerContextItem = {
  id: string
  kind: string
  title: string
  state: string
  archived: boolean
  deleted: boolean
  effortMinutes?: number
  due?: string
  plannedStart?: string
  owner?: string
  openAsks: number
  proposals: number
  lastActivityAt?: string
  outcome?: string
  description?: string
  parentIds: string[]
  childIds: string[]
  dependencyIds: string[]
  dependentIds: string[]
  paths: string[][]
  checklist: { id: string; text: string; done: boolean; doneAt?: string; promotedTo?: string }[]
  executions: LedgerExecutionSummary[]
  artifacts: { id: string; kind: string; title: string; ref: string; state?: string }[]
  asks: {
    id: string
    question: string
    context?: string
    kind: string
    options: { label: string; recommended?: boolean }[]
    answer?: { label?: string; text?: string }
  }[]
}

export type LedgerContext = {
  kind: 'LedgerContext'
  matchedBy: 'session' | 'binding' | 'item' | 'none'
  focusItemId?: string
  boundItemIds: string[]
  items: LedgerContextItem[]
}

export type LedgerContextOptions = {
  itemId?: string
  nativeId?: string
  sessionId?: string
}

export type LedgerOverviewNode = {
  id: string
  kind: string
  title: string
  state: string
  archived: boolean
  deleted: boolean
  effortMinutes?: number
  due?: string
  plannedStart?: string
  openAsks: number
  proposals: number
  lastActivityAt?: string
  outcome?: string
  description?: string
  searchText?: string
}

export type LedgerOverview = {
  compiledAt: string
  projectIds: string[]
  graph: {
    nodes: Record<string, LedgerOverviewNode>
    children: Record<string, string[]>
    parents: Record<string, string[]>
    roots: string[]
    paths: Record<string, string[][]>
    rollup: Record<
      string,
      { descendants: number; done: number; effortMinutes: number; unestimated: number }
    >
  }
  attention: {
    asks: { workId: string; askId: string; question: string }[]
    proposals: { workId: string; relationId: string; kind: string; to: string }[]
    proposedWork: { workId: string; title: string }[]
  }
}

export const ledgerWorkspaceNativeId = (instanceId: string) => `workspace:${instanceId}`

/** 閲覧ページ（iframe）から届く操作。書き込みは埋め込んだ側が本人として行う。 */
export type LedgerViewerMessage =
  | { source: 'task-common'; type: 'answer'; askId: string; label: string }
  | { source: 'task-common'; type: 'revoke'; decisionId: string }
  | { source: 'task-common'; type: 'confirm'; relationId: string }
  | { source: 'task-common'; type: 'open'; itemId: string }
  | { source: 'task-common'; type: 'state'; itemId: string; state: 'open' | 'rejected' }
  | {
      source: 'task-common'
      type: 'view'
      version?: 1
      tab: LedgerViewerTab
      selected?: string | null
      state?: LedgerViewerState
    }
