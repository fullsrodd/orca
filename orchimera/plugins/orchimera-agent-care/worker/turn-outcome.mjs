// Whether the newest turn in a Claude transcript or Codex rollout answered or failed on an API error.
// Port of Orchimera's agent-turn-api-failure.ts. Codex sends no Stop hook for a failed turn and
// Claude folds StopFailure into `done`, but both CLIs persist the failure in the transcript.
import { open, stat } from 'node:fs/promises'

export const API_ERROR_RESUME_MAX_ATTEMPTS = 5
const BACKOFF_INITIAL_MS = 30_000
const NETWORK_INITIAL_MS = 5_000
// A network outage would otherwise add a message every minute.
const NETWORK_MAX_MS = 5 * 60_000
const TAIL_BYTES = 512 * 1024

/** Codex `backoff()`: doubling with ±10% jitter; null once attempts run out or waiting won't help. */
export function resumeDelayMs(retryClass, attempt, random = Math.random) {
  const doublings = Math.max(0, attempt - 1)
  if (retryClass === 'network') {
    return Math.min(NETWORK_INITIAL_MS * 2 ** doublings, NETWORK_MAX_MS)
  }
  if (retryClass === 'final' || attempt > API_ERROR_RESUME_MAX_ATTEMPTS) {
    return null
  }
  return Math.round(BACKOFF_INITIAL_MS * 2 ** doublings * (0.9 + 0.2 * random()))
}

/** Newest turn boundary in the file's tail, or undefined when the tail holds none. */
export async function readNewestTurnOutcome(path) {
  const info = await stat(path)
  const start = Math.max(0, info.size - TAIL_BYTES)
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(info.size - start)
    await handle.read(buffer, 0, buffer.length, start)
    const lines = buffer.toString('utf8').split('\n')
    for (let i = lines.length - 1; i >= (start > 0 ? 1 : 0); i -= 1) {
      const verdict = turnBoundaryVerdict(lines[i])
      if (verdict) {
        return verdict
      }
    }
    return undefined
  } finally {
    await handle.close()
  }
}

export function turnBoundaryVerdict(line) {
  if (!line.includes('"event_msg"') && !line.includes('"type":"assistant"') && !line.includes('"type":"user"')) {
    return undefined
  }
  let entry
  try {
    entry = JSON.parse(line)
  } catch {
    return undefined
  }
  if (entry?.type === 'event_msg') {
    return codexVerdict(entry)
  }
  if (entry?.type === 'assistant' || entry?.type === 'user') {
    return claudeVerdict(entry)
  }
  return undefined
}

// Claude Code wording from real transcripts. `rate_limit` covers both a plan limit and congestion.
const CLAUDE_USAGE_LIMIT = /hit your [a-z ]*limit|out of usage credits|run out of credits/i
const CLAUDE_ACCOUNT_RATE_LIMIT = /this request would exceed your account(?:'s)? rate limit/i
const CLAUDE_NO_CONNECTION =
  /unable to connect|ENOTFOUND|ECONNREFUSED|ConnectionRefused|ECONNRESET|getaddrinfo|ETIMEDOUT|ETIMEOUT/i

function claudeVerdict(entry) {
  if (entry.type !== 'assistant' || entry.isApiErrorMessage !== true) {
    return { kind: 'answered' }
  }
  const error = typeof entry.error === 'string' ? entry.error : 'unknown'
  const content = Array.isArray(entry.message?.content) ? entry.message.content : []
  const text = content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ').trim()
  let retryClass = 'final'
  if (error === 'rate_limit') {
    retryClass = CLAUDE_USAGE_LIMIT.test(text) || CLAUDE_ACCOUNT_RATE_LIMIT.test(text) ? 'final' : 'backoff'
  } else if (error === 'overloaded') {
    retryClass = 'backoff'
  } else if (error === 'server_error') {
    retryClass = CLAUDE_NO_CONNECTION.test(text) ? 'network' : 'backoff'
  }
  return {
    kind: 'failed',
    turnKey: typeof entry.uuid === 'string' ? entry.uuid : `claude:${entry.timestamp}`,
    failedAt: timeMs(entry.timestamp),
    reason: text.slice(0, 160) || error,
    retryClass
  }
}

// codex-rs CodexErrorInfo mapped through CodexErr::retry_delay.
const CODEX_BACKOFF_INFO = new Set(['rate_limit_exceeded', 'server_overloaded', 'internal_server_error', 'policy_capacity_unavailable'])
const CODEX_STATUS_VARIANTS = new Set([
  'http_connection_failed',
  'response_stream_connection_failed',
  'response_stream_disconnected',
  'response_too_many_failed_attempts'
])
const CODEX_INCOMPLETE_RESPONSE = /^Incomplete response returned, reason: (\S+)/

function codexVerdict(entry) {
  const payload = entry.payload
  if (payload?.type === 'task_started' || payload?.type === 'turn_aborted') {
    return { kind: 'answered' }
  }
  if (payload?.type !== 'task_complete') {
    return undefined
  }
  const error = payload.error
  if (!error || typeof error !== 'object') {
    return { kind: 'answered' }
  }
  return {
    kind: 'failed',
    turnKey: typeof payload.turn_id === 'string' ? payload.turn_id : `codex:${entry.timestamp}`,
    failedAt: timeMs(entry.timestamp),
    reason: typeof error.message === 'string' ? error.message.slice(0, 160) : 'unknown',
    retryClass: codexIncompleteClass(error.message) ?? codexRetryClass(error.codex_error_info)
  }
}

// A stream that ended before the response finished is resumable; a content filter is not.
function codexIncompleteClass(message) {
  const reason = typeof message === 'string' ? CODEX_INCOMPLETE_RESPONSE.exec(message)?.[1] : null
  if (!reason) {
    return null
  }
  return reason === 'content_filter' ? 'final' : 'backoff'
}

function codexRetryClass(info) {
  if (typeof info === 'string') {
    return CODEX_BACKOFF_INFO.has(info) ? 'backoff' : 'final'
  }
  const [variant, detail] = Object.entries(info && typeof info === 'object' ? info : {})[0] ?? []
  if (!variant || !CODEX_STATUS_VARIANTS.has(variant)) {
    return 'final'
  }
  const status = detail?.http_status_code
  if (typeof status !== 'number') {
    // No HTTP status: the request never reached a server.
    return variant.endsWith('connection_failed') ? 'network' : 'backoff'
  }
  return status === 408 || status === 429 || status >= 500 ? 'backoff' : 'final'
}

function timeMs(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(ms) ? null : ms
}
