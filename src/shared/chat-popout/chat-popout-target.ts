// What a chat pop-out window shows: one structured chat, named the way the main pane names it.
import type { AgentType } from '../agent-status/contracts/agent-status-types'

export type ChatPopoutTarget = {
  /** The main window's tab id; the pop-out reuses it so per-tab drafts and memory line up. */
  tabId: string
  worktreeId: string
  sessionId: string
  agent: AgentType
  /** The tab's execution host id; the pop-out resolves its runtime target from it. */
  owner: string
  title: string
}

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
  const tabId = cleanId(record.tabId)
  const sessionId = cleanId(record.sessionId)
  const agent = cleanId(record.agent)
  // Worktree ids carry filesystem paths and host ids carry host names, so they get a shape check only.
  const owner = cleanOpaque(record.owner)
  const worktreeId = cleanOpaque(record.worktreeId)
  if (!tabId || !sessionId || !agent || !owner || !worktreeId) {
    return null
  }
  return { tabId, worktreeId, sessionId, agent, owner, title: cleanText(record.title) }
}

export function chatPopoutKey(target: ChatPopoutTarget): string {
  return `${target.owner}:${target.sessionId}`
}

export function chatPopoutQuery(target: ChatPopoutTarget): string {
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
  return parseChatPopoutTarget(Object.fromEntries(new URLSearchParams(search)))
}
