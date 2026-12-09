// What a chat pop-out window shows: one structured chat, named the way the main pane names it.
import type { AgentType } from '../agent-status/contracts/agent-status-types'

type ChatPopoutSessionBase = {
  kind?: 'session'
  /** The main window's tab id; the pop-out reuses it so per-tab drafts and memory line up. */
  tabId: string
  worktreeId: string
  sessionId: string
  agent: AgentType
  title: string
}

export type ChatPopoutStructuredSessionTarget = ChatPopoutSessionBase & {
  mode?: 'structured'
  /** The tab's execution host id; the pop-out resolves its runtime target from it. */
  owner: string
}

export type ChatPopoutTerminalSessionTarget = ChatPopoutSessionBase & {
  mode: 'terminal'
  paneKey: string
  ptyId: string | null
  transcriptPath?: string
  runtimeEnvironmentId?: string
}

export type ChatPopoutSessionTarget =
  | ChatPopoutStructuredSessionTarget
  | ChatPopoutTerminalSessionTarget

export type ChatPopoutWorkspaceTarget = {
  kind: 'workspace'
  workspaceId: string
  title: string
  sessions: ChatPopoutSessionTarget[]
}

export type ChatPopoutTarget = ChatPopoutSessionTarget | ChatPopoutWorkspaceTarget

const MAX_FIELD = 512
// Tab, session and agent ids are uuid-like tokens: no path separators or dot segments.
const ID_PATTERN = /^[\w:-]+$/

function cleanId(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_FIELD &&
    ID_PATTERN.test(value)
    ? value
    : null
}

// oxlint-disable-next-line no-control-regex -- control characters are what this refuses
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

function cleanOpaque(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    value.search(CONTROL_CHARACTERS) === -1
    ? value
    : null
}

function cleanText(value: unknown): string {
  // Window titles: no control characters, bounded.
  return typeof value === 'string' ? value.replace(CONTROL_CHARACTERS, ' ').slice(0, 200) : ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A target from untrusted input (IPC args or the pop-out's own URL), or null when any id is malformed. */
export function parseChatPopoutTarget(input: unknown): ChatPopoutTarget | null {
  if (!isRecord(input)) {
    return null
  }
  const record = input
  if (record.kind === 'workspace') {
    const workspaceId = cleanOpaque(record.workspaceId)
    if (!workspaceId || !Array.isArray(record.sessions)) {
      return null
    }
    const sessions: ChatPopoutSessionTarget[] = []
    for (const value of record.sessions) {
      if (!isRecord(value)) {
        return null
      }
      const session = parseChatPopoutSessionTarget(value)
      if (!session) {
        return null
      }
      sessions.push(session)
    }
    return {
      kind: 'workspace',
      workspaceId,
      title: cleanText(record.title),
      sessions
    }
  }
  return parseChatPopoutSessionTarget(record)
}

function parseChatPopoutSessionTarget(
  record: Record<string, unknown>
): ChatPopoutSessionTarget | null {
  const tabId = cleanId(record.tabId)
  const sessionId = cleanId(record.sessionId)
  const agent = cleanId(record.agent)
  // Worktree ids carry filesystem paths and host ids carry host names, so they get a shape check only.
  const worktreeId = cleanOpaque(record.worktreeId)
  if (!tabId || !sessionId || !agent || !worktreeId) {
    return null
  }
  if (record.mode === 'terminal') {
    const paneKey = cleanOpaque(record.paneKey)
    const ptyId = record.ptyId === null ? null : cleanOpaque(record.ptyId)
    const transcriptPath =
      record.transcriptPath === undefined ? undefined : cleanOpaque(record.transcriptPath)
    const runtimeEnvironmentId =
      record.runtimeEnvironmentId === undefined
        ? undefined
        : cleanOpaque(record.runtimeEnvironmentId)
    if (!paneKey || (record.ptyId !== null && !ptyId) || record.transcriptPath === null) {
      return null
    }
    return {
      ...(record.kind === 'session' ? { kind: 'session' as const } : {}),
      mode: 'terminal',
      tabId,
      worktreeId,
      sessionId,
      agent,
      paneKey,
      ptyId,
      ...(transcriptPath ? { transcriptPath } : {}),
      ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {}),
      title: cleanText(record.title)
    }
  }
  const owner = cleanOpaque(record.owner)
  if (!owner) {
    return null
  }
  return {
    ...(record.kind === 'session' ? { kind: 'session' as const } : {}),
    tabId,
    worktreeId,
    sessionId,
    agent,
    owner,
    title: cleanText(record.title)
  }
}

export function chatPopoutKey(target: ChatPopoutTarget): string {
  return target.kind === 'workspace'
    ? `workspace:${target.workspaceId}`
    : chatPopoutSessionKey(target)
}

export function chatPopoutSessionKey(target: ChatPopoutSessionTarget): string {
  return target.mode === 'terminal' ? target.paneKey : `${target.owner}:${target.sessionId}`
}

export function chatPopoutQuery(target: ChatPopoutTarget): string {
  if (target.kind === 'workspace') {
    return new URLSearchParams({ workspace: JSON.stringify(target) }).toString()
  }
  if (target.mode === 'terminal') {
    return new URLSearchParams({ session: JSON.stringify(target) }).toString()
  }
  return new URLSearchParams({
    tabId: target.tabId,
    worktreeId: target.worktreeId,
    sessionId: target.sessionId,
    agent: target.agent,
    owner: target.owner,
    title: target.title
  }).toString()
}

export function chatPopoutTargetFromQuery(search: string): ChatPopoutTarget | null {
  const params = new URLSearchParams(search)
  const workspace = params.get('workspace')
  if (workspace) {
    try {
      return parseChatPopoutTarget(JSON.parse(workspace))
    } catch {
      return null
    }
  }
  const session = params.get('session')
  if (session) {
    try {
      return parseChatPopoutTarget(JSON.parse(session))
    } catch {
      return null
    }
  }
  return parseChatPopoutTarget(Object.fromEntries(params))
}
