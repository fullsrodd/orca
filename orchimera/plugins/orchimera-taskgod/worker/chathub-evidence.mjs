// Read-only identity and addressee evidence from the owner's existing chathub MCP (plan A, approved
// by the owner: "読み取り専用で進める"). Ported from Orchimera's dot (src/main/dot/):
//   dot-chathub-mcp-read.ts — the read allowlist, evidence:true, how a request is keyed;
//   dot-chathub-mcp-evidence.ts — the structuredContent (version 1) contract and its bindings;
//   dot-notification-collection.ts — who the owner is and whether a message is addressed to them.
// The chathub side (tools/mcp-chathub notification-evidence.cjs) answers evidence:true calls with
// that structuredContent; it is not signed.
//
// Boundaries:
// - Only the five read tools of the old allowlist can be called; anything else throws before any
//   I/O (no send, no mark-read). Calls carry evidence:true; a text-only answer is not evidence.
// - Requests are built from the ledger's own case (source, key, account) after normalising it; a
//   Bot's ids are never fetched freely. Each prepare() checks at most maxCases cases and
//   maxMessages messages, each call has a timeout and the whole prepare a deadline.
// - Bodies are used in memory only: the cache keeps a fingerprint (SHA-256), never the text.
//   Nothing here logs a body, the launch definition or the server's stderr (only its size).
// - Any failure (no definition, launch failure, timeout, crash, no evidence, wrong shape, binding
//   or body mismatch) is "unverified" with a reason; a cached verified result is returned only
//   while the message id, room/thread, body fingerprint and owner/account still match and the
//   evidence is under 30 minutes old.
// This is a part only: the worker (main.mjs) does not use it; its default stays unverifiedIdentity.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isMentionDigestRoom } from './case-ledger.mjs'
import { resolveChathubLaunch } from './chathub-launch.mjs'

export const READ_TOOLS = Object.freeze(['chathub_messages', 'chathub_mail_accounts', 'chathub_mail_thread', 'chathub_mail_message', 'chathub_sync_audit'])
const READ_TOOL_SET = new Set(READ_TOOLS)
const FRESH_MS = 30 * 60_000
const RECENT_MS = 24 * 3_600_000
/** Re-reads of candidates already read wait at least this long (the old dot's discovery and full collection ran every 1 and 10 minutes). */
export const MIN_READ_INTERVAL_MS = 5 * 60_000
/** After a failed read, that message is not read again for this long (the old full collection interval). */
export const FAILURE_BACKOFF_MS = 10 * 60_000
// Bounds on what is taken from chathub, checked on the raw stdout bytes before any JSON parse (this
// client is its own stdio JSON-RPC reader, no SDK buffer in between). chathub_mail_thread ignores
// max_messages when evidence:true and returns the whole thread (R1; chathub notification-evidence.cjs),
// so these bound memory, not the request.
/** One response line (without its newline): more and the read stops and the child is ended. */
export const MAX_LINE_BYTES = 2 * 1024 * 1024
/** All stdout of one session (one prepare): more and the read stops and the child is ended. */
export const MAX_SESSION_BYTES = 8 * 1024 * 1024
/** A mail thread's messages in one evidence answer (the old max_messages): more is unverified. */
export const MAIL_MAX_MESSAGES = 50
/** A mail thread's bodies together (UTF-8 bytes): more is unverified. */
export const MAIL_MAX_BODY_BYTES = 1024 * 1024
/** chathub as a whole after consecutive failed sessions: 5, 10, 20, then 30 minutes; reset by a success. */
export const CHATHUB_BACKOFF_MS = [5 * 60_000, 10 * 60_000, 20 * 60_000, 30 * 60_000]
const MAIL_KEY = /^[\w-]+~[\w-]+$/
const EMAIL = /^[^\s@]+@[^\s@]+$/
const CHAT_ROOM = /^![^\s]{1,499}$/
const CHAT_EVENT = /^\$[^\s]{1,499}$/

const fail = (code) => Object.assign(new Error(code), { code })
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value) => typeof value === 'string'
const isFilled = (value) => typeof value === 'string' && value.length > 0
const isPositiveInt = (value) => Number.isInteger(value) && value > 0
export const fingerprint = (text) => createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
const addresses = (value) => String(value ?? '').toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+/g) ?? []
const sameBody = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').trim() === String(b ?? '').replace(/\r\n/g, '\n').trim()

// The MCP client ---------------------------------------------------------------------------------

/** The environment a stdio MCP server gets by default (as the MCP SDK's), plus the definition's env. */
function launchEnv(launch) {
  const base = {}
  for (const key of ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', 'LANG', 'TMPDIR']) {
    if (typeof process.env[key] === 'string') base[key] = process.env[key]
  }
  // A collector must not publish itself as the owner's foreground agent session (as the old dot).
  return { ...base, ...launch.env, ORCA_PANE_KEY: '' }
}

/**
 * A read-only stdio MCP session on the known chathub definition. call(name, args) → structuredContent
 * (or throws a coded Error). close() ends only this ChildProcess: stdin end, SIGTERM, then SIGKILL
 * after graceMs; a child that never got a pid is never signalled.
 */
export function createChathubReader({
  launch,
  spawnFn = spawn,
  callTimeoutMs = 20_000,
  graceMs = 2_000,
  maxLineBytes = MAX_LINE_BYTES,
  maxSessionBytes = MAX_SESSION_BYTES
}) {
  let child
  try {
    child = spawnFn(launch.command, [...launch.args], { env: launchEnv(launch), stdio: ['pipe', 'pipe', 'pipe'] })
  } catch {
    child = null
  }
  const pending = new Map()
  let nextId = 1
  let exited = child === null
  let failure = child === null ? 'mcp_launch_failed' : null
  const stderr = { chunks: 0, bytes: 0 }
  // The line being received, as raw byte chunks (no decoding, no parse until it is complete).
  let lineParts = []
  let lineBytes = 0
  let sessionBytes = 0
  let aborted = false
  const rejectAll = (code) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(fail(code))
    }
    pending.clear()
  }
  let exitedPromise = Promise.resolve()
  if (child) {
    exitedPromise = new Promise((resolve) => {
      const done = () => {
        exited = true
        rejectAll(failure ?? 'mcp_server_exited')
        resolve()
      }
      child.once('exit', done)
      child.once('close', done)
      child.once('error', () => {
        // The message of a spawn error names the command: never kept.
        failure = 'mcp_launch_failed'
        if (child.pid === undefined) done()
      })
    })
    // stderr may echo the definition or tokens: only counted, never kept.
    child.stderr?.on('data', (chunk) => {
      stderr.chunks += 1
      stderr.bytes += chunk.length
    })
    child.stdin?.on('error', () => {})
    // Too much: stop reading at once (the pipe is destroyed, nothing more is taken in), drop what was
    // received, fail every waiting call and end the child (close(): only this ChildProcess).
    const abort = () => {
      aborted = true
      lineParts = []
      lineBytes = 0
      failure = 'mcp_response_too_large'
      rejectAll('mcp_response_too_large')
      child.stdout?.removeAllListeners('data')
      child.stdout?.on('error', () => {})
      child.stdout?.destroy()
      void close()
    }
    child.stdout?.on('data', (chunk) => {
      if (aborted) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      sessionBytes += bytes.length
      if (sessionBytes > maxSessionBytes) return abort()
      let start = 0
      let end
      while ((end = bytes.indexOf(0x0a, start)) >= 0) {
        const piece = bytes.subarray(start, end)
        lineBytes += piece.length
        if (lineBytes > maxLineBytes) return abort()
        lineParts.push(piece)
        const line = Buffer.concat(lineParts).toString('utf8').trim()
        lineParts = []
        lineBytes = 0
        start = end + 1
        handleLine(line)
      }
      const rest = bytes.subarray(start)
      lineBytes += rest.length
      if (lineBytes > maxLineBytes) return abort()
      if (rest.length > 0) lineParts.push(rest)
    })
    function handleLine(line) {
      if (!line) return
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      const waiting = isRecord(message) ? pending.get(message.id) : undefined
      if (!waiting) return
      pending.delete(message.id)
      clearTimeout(waiting.timer)
      if (isRecord(message.error) || !isRecord(message.result)) waiting.reject(fail('mcp_read_result_unverified'))
      else waiting.resolve(message.result)
    }
  }

  function request(method, params, timeoutMs) {
    if (exited || !child?.stdin?.writable) return Promise.reject(fail(failure ?? 'mcp_server_exited'))
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(fail('mcp_call_timeout'))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  let started = null
  function start(timeoutMs = callTimeoutMs) {
    started ??= request(
      'initialize',
      { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'orchimera-taskgod-evidence-read-only', version: '1.0.0' } },
      timeoutMs
    ).then(() => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    })
    return started
  }

  /** One allowlisted read; evidence:true is always sent. Resolves the structuredContent. */
  async function call(name, args = {}, timeoutMs = callTimeoutMs) {
    if (!READ_TOOL_SET.has(name)) throw fail('mcp_read_tool_refused')
    await start(timeoutMs)
    const result = await request('tools/call', { name, arguments: { ...args, evidence: true } }, timeoutMs)
    const content = Array.isArray(result.content) ? result.content : null
    if (result.isError === true) {
      const unavailable = content?.some((item) => isRecord(item) && item.type === 'text' && isText(item.text) && item.text.startsWith('notification_evidence_unavailable'))
      throw fail(unavailable ? 'mcp_evidence_unavailable' : 'mcp_read_result_unverified')
    }
    if (!content || content.length !== 1 || !isRecord(content[0]) || content[0].type !== 'text' || !isFilled(String(content[0].text ?? '').trim())) {
      throw fail('mcp_read_result_unverified')
    }
    // A text-only answer has no machine identity or time proof: not evidence.
    if (result.structuredContent === undefined) throw fail('mcp_evidence_unavailable')
    return result.structuredContent
  }

  let closing = null
  function close() {
    closing ??= (async () => {
      rejectAll('mcp_closed')
      if (!child || child.pid === undefined || exited) {
        await Promise.race([exitedPromise, new Promise((resolve) => setTimeout(resolve, graceMs).unref?.())])
        return
      }
      try {
        child.stdin.end()
      } catch {}
      const send = (signal) => {
        if (!exited && child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill(signal)
      }
      send('SIGTERM')
      let timer
      await Promise.race([
        exitedPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            send('SIGKILL')
            resolve()
          }, graceMs)
        })
      ])
      clearTimeout(timer)
      await Promise.race([exitedPromise, new Promise((resolve) => setTimeout(resolve, graceMs).unref?.())])
    })()
    return closing
  }

  // received(): stdout bytes taken in (counts only), so a test can see where the read stopped.
  return { start, call, close, stderr: () => ({ ...stderr }), received: () => ({ bytes: sessionBytes, aborted }), child: () => child }
}

// Requests from the ledger -----------------------------------------------------------------------

/** The read for one ledger case, from its own normalised identity; null when it cannot be keyed. */
export function requestFor(entry) {
  if (entry.source === 'mail') {
    const key = String(entry.key ?? '')
    const account = String(entry.account ?? '')
    if (!MAIL_KEY.test(key) || key.length > 500 || !EMAIL.test(account) || account.length > 256) return null
    return { tool: 'chathub_mail_thread', args: { thread_id: key, max_messages: 50, body_chars: 4000, account_id: key.split('~')[0] } }
  }
  if (entry.source === 'chat') {
    const key = String(entry.key ?? '')
    const account = entry.account === undefined ? '' : String(entry.account)
    if (!CHAT_ROOM.test(key) || account.length > 256 || /\s/.test(account)) return null
    return { tool: 'chathub_messages', args: { roomId: key, ...(account ? { account_id: account } : {}), limit: 100 } }
  }
  return null
}

// Matching the evidence (the old rules) --------------------------------------------------------

const shapeOk = {
  base: (w) =>
    isRecord(w) &&
    w.version === 1 &&
    isPositiveInt(w.checkedAt) &&
    typeof w.fullText === 'boolean' &&
    typeof w.historyComplete === 'boolean' &&
    w.upstreamLatestVerified === false &&
    Array.isArray(w.reasons) &&
    w.reasons.every(isText),
  mailMessage: (m) => isRecord(m) && isFilled(m.id) && isFilled(m.from) && isFilled(m.to) && isPositiveInt(m.at) && isFilled(m.text) && m.bodyLoaded === true,
  mail: (w) =>
    shapeOk.base(w) &&
    w.source === 'mail' &&
    w.attachmentsVerified === false &&
    isRecord(w.account) &&
    isFilled(w.account.id) &&
    isText(w.account.email) &&
    EMAIL.test(w.account.email) &&
    isFilled(w.threadId) &&
    Array.isArray(w.messages) &&
    w.messages.length > 0 &&
    w.messages.every(shapeOk.mailMessage) &&
    isRecord(w.inventory) &&
    Array.isArray(w.inventory.ids) &&
    w.inventory.ids.length > 0 &&
    w.inventory.ids.every(isText) &&
    w.inventory.stable === true &&
    w.inventory.complete === true &&
    w.inventory.scope === 'authenticated_backend_thread',
  event: (e) =>
    isRecord(e) &&
    isText(e.event_id) &&
    e.event_id.startsWith('$') &&
    isText(e.sender) &&
    e.sender.startsWith('@') &&
    isPositiveInt(e.origin_server_ts) &&
    isText(e.type) &&
    isRecord(e.content) &&
    isText(e.content.body) &&
    isText(e.content.msgtype) &&
    (e.content.formatted_body === undefined || isText(e.content.formatted_body)) &&
    (e.content['m.mentions'] === undefined || (isRecord(e.content['m.mentions']) && Array.isArray(e.content['m.mentions'].user_ids) && e.content['m.mentions'].user_ids.every(isText))) &&
    (e.content['m.relates_to'] === undefined || (isRecord(e.content['m.relates_to']) && isText(e.content['m.relates_to'].rel_type) && isText(e.content['m.relates_to'].event_id))),
  chat: (w) =>
    shapeOk.base(w) &&
    w.source === 'chat' &&
    isRecord(w.owner) &&
    isFilled(w.owner.accountId) &&
    isText(w.owner.userId) &&
    w.owner.userId.startsWith('@') &&
    isText(w.owner.primaryUserId) &&
    w.owner.primaryUserId.startsWith('@') &&
    w.owner.verified === true &&
    isText(w.roomId) &&
    w.roomId.startsWith('!') &&
    Array.isArray(w.events) &&
    w.events.every(shapeOk.event) &&
    isRecord(w.participants) &&
    Array.isArray(w.participants.joined) &&
    w.participants.joined.every((id) => isText(id) && id.startsWith('@')) &&
    typeof w.participants.verified === 'boolean' &&
    typeof w.direct === 'boolean'
}

const unverified = (...reasons) => ({ verified: false, addressedToUser: false, reasons })
const fresh = (checkedAt, now) => !(checkedAt > now || now - checkedAt > FRESH_MS)

/**
 * Mail: one result per ledger message (Map id → { verified, addressedToUser, reasons, identity,
 * checkedAt }). Bindings as dot-chathub-mcp-evidence.ts; the owner is the account's address and a
 * message is to them only when To holds exactly that one address (Cc is not read).
 */
export function verifyMailEvidence(entry, messages, wire, now) {
  const all = (result) => new Map(messages.map((m) => [m.id, result]))
  // A whole long thread (max_messages is ignored with evidence:true) is not matched at all.
  if (isRecord(wire) && Array.isArray(wire.messages)) {
    if (wire.messages.length > MAIL_MAX_MESSAGES) return all(unverified('thread_message_count_exceeds_limit'))
    const bodyBytes = wire.messages.reduce((sum, m) => sum + (isRecord(m) && isText(m.text) ? Buffer.byteLength(m.text, 'utf8') : 0), 0)
    if (bodyBytes > MAIL_MAX_BODY_BYTES) return all(unverified('thread_body_exceeds_limit'))
  }
  if (!shapeOk.mail(wire)) return all(unverified('mcp_evidence_shape_invalid'))
  const key = String(entry.key)
  const identity = String(entry.account).toLowerCase()
  if (wire.threadId !== key || !key.startsWith(`${wire.account.id}~`) || wire.account.email.toLowerCase() !== identity) {
    return all(unverified('mcp_mail_binding_changed'))
  }
  if (!fresh(wire.checkedAt, now)) return all(unverified('mcp_evidence_stale'))
  const ids = wire.messages.map((m) => m.id).sort()
  if (
    new Set(ids).size !== ids.length ||
    !ids.every((id) => id.startsWith(`${wire.account.id}~`)) ||
    JSON.stringify(ids) !== JSON.stringify([...wire.inventory.ids].sort()) ||
    !wire.fullText ||
    !wire.historyComplete
  ) {
    return all(unverified('mcp_mail_inventory_unverified'))
  }
  return new Map(
    messages.map((m) => {
      const original = wire.messages.find((item) => item.id === m.id)
      if (!original) return [m.id, unverified('mcp_original_missing')]
      if (!sameBody(original.text, m.text)) return [m.id, unverified('original_body_changed')]
      const fromMe = addresses(original.from).includes(identity)
      const to = addresses(original.to)
      // A later message from the owner in the thread (the old personal_reply_observed).
      const replied = wire.messages.some((other) => other.id !== original.id && addresses(other.from).includes(identity) && other.at >= original.at)
      return [
        m.id,
        {
          verified: true,
          addressedToUser: !fromMe && to.length === 1 && to[0] === identity,
          reasons: [...wire.reasons],
          identity,
          checkedAt: wire.checkedAt,
          evidenceAt: original.at,
          personalReplyObserved: replied,
          sender: original.from
        }
      ]
    })
  )
}

/**
 * Chat: bindings as dot-chathub-mcp-evidence.ts; the owner is owner.userId; a message is to them
 * when m.mentions names them (or, without m.mentions, formatted_body links them and only them), or
 * the room is a verified direct room of exactly the owner and the sender.
 */
export function verifyChatEvidence(entry, messages, wire, now) {
  const all = (result) => new Map(messages.map((m) => [m.id, result]))
  if (!shapeOk.chat(wire)) return all(unverified('mcp_evidence_shape_invalid'))
  if (wire.owner.userId !== wire.owner.primaryUserId || wire.roomId !== entry.key || (entry.account && wire.owner.accountId !== entry.account)) {
    return all(unverified('mcp_chat_binding_changed'))
  }
  if (!fresh(wire.checkedAt, now)) return all(unverified('mcp_evidence_stale'))
  if (new Set(wire.events.map((e) => e.event_id)).size !== wire.events.length) return all(unverified('mcp_chat_original_missing'))
  const identity = wire.owner.userId
  const encrypted = wire.events.some((e) => e.type === 'm.room.encrypted')
  return new Map(
    messages.map((m) => {
      if (!CHAT_EVENT.test(String(m.id))) return [m.id, unverified('chat_original_identity_missing')]
      const event = wire.events.find((e) => e.event_id === m.id)
      if (!event || event.type !== 'm.room.message' || !event.content.body) return [m.id, unverified('mcp_chat_original_missing')]
      if (event.content.body !== m.text) return [m.id, unverified('original_body_changed')]
      if (!wire.fullText || encrypted || event.content.body.startsWith('LINE rich message. Check LINE for full details.')) {
        return [m.id, unverified('full_text_missing')]
      }
      if (wire.events.some((e) => e.content['m.relates_to']?.rel_type === 'm.replace' && e.content['m.relates_to']?.event_id === m.id)) {
        return [m.id, unverified('chat_original_edit_observed')]
      }
      const fromMe = event.sender === identity
      const mentions = event.content['m.mentions']?.user_ids
      const formatted = event.content.formatted_body ?? ''
      let addressed =
        (Array.isArray(mentions) && mentions.includes(identity)) ||
        (!Array.isArray(mentions) && formatted.includes(`https://matrix.to/#/${identity}`) && (formatted.match(/https:\/\/matrix\.to\/#\/@/g) ?? []).length === 1)
      if (!addressed && wire.direct && wire.participants.verified) {
        const joined = wire.participants.joined
        if (joined.length === 2 && joined.includes(identity)) addressed = !fromMe && joined.includes(event.sender)
      }
      const replied = wire.events.some(
        (other) => other.event_id !== event.event_id && other.type === 'm.room.message' && other.sender === identity && other.origin_server_ts >= event.origin_server_ts
      )
      return [
        m.id,
        {
          verified: true,
          addressedToUser: !fromMe && addressed,
          reasons: [...wire.reasons],
          identity,
          checkedAt: wire.checkedAt,
          evidenceAt: event.origin_server_ts,
          personalReplyObserved: replied,
          sender: event.sender
        }
      ]
    })
  )
}

// The verifier ---------------------------------------------------------------------------------

const cacheKey = (entry, message) => `${entry.source}\u0000${entry.key}\u0000${message.id}`

/**
 * prepare(cases) reads the evidence for the newest candidates (inbound mail/chat messages of the
 * last 24 hours, Mention digest rooms excluded), within the limits, and replaces the cache.
 * Reads are kept to what is needed: a message with a usable result is not read again (verified:
 * until 30 minutes after checkedAt; failed: FAILURE_BACKOFF_MS), and re-reads wait
 * MIN_READ_INTERVAL_MS after the last read unless a new candidate came in. No candidate needing a
 * read, no chathub started. After consecutive failed sessions (no answer at all: launch failure,
 * timeout, crash, evidence unavailable, too large) chathub is not started for CHATHUB_BACKOFF_MS
 * (5, 10, 20, then 30 minutes), new candidates included; one session with an answer resets it.
 * verifier(entry, message) is the synchronous identityVerifier case-notices.mjs takes; a verified
 * answer carries the evidence's own evidenceAt, personalReplyObserved and sender. Only the latest
 * started prepare sets the cache (an older one finishing later is discarded), and while it runs
 * every answer is unverified ('evidence_refreshing').
 * resolveLaunch and createReader are injectable for tests (a made-up chathub stub).
 */
export function createChathubIdentityVerifier({
  resolveLaunch = () => resolveChathubLaunch(),
  createReader = (launch) => createChathubReader({ launch }),
  now = Date.now,
  maxCases = 6,
  maxMessages = 20,
  callTimeoutMs = 20_000,
  deadlineMs = 60_000,
  minReadIntervalMs = MIN_READ_INTERVAL_MS,
  failureBackoffMs = FAILURE_BACKOFF_MS,
  log = () => {}
} = {}) {
  let cache = new Map()
  // Each prepare gets a number; only the latest started one may set the cache, and while it runs
  // the verifier answers unverified (an older result is never served during or after a newer read).
  let latest = 0
  let running = 0
  // When chathub was last read (a launch); re-reads wait minReadIntervalMs, new candidates do not.
  let lastReadAt = null
  // chathub as a whole: consecutive failed sessions and until when it is not started again (even
  // for a new candidate). A session with any answer read resets it.
  let failedSessions = 0
  let blockedUntil = 0

  function candidates(cases, at) {
    const picked = []
    const sorted = [...cases]
      .filter((entry) => ['mail', 'chat'].includes(entry?.source) && Array.isArray(entry.messages) && !(entry.source === 'chat' && isMentionDigestRoom(entry.title)))
      .map((entry) => ({ entry, messages: entry.messages.filter((m) => !m.fromMe && String(m.text ?? '').trim() && Number.isFinite(m.at) && m.at <= at && at - m.at <= RECENT_MS) }))
      .filter((item) => item.messages.length > 0)
      .sort((a, b) => Math.max(...b.messages.map((m) => m.at)) - Math.max(...a.messages.map((m) => m.at)))
    for (const item of sorted) picked.push(item)
    return picked
  }

  async function prepare(cases) {
    const generation = ++latest
    running = generation
    const started = now()
    const next = new Map()
    const record = (entry, message, result, retry = false) =>
      next.set(cacheKey(entry, message), {
        attemptAt: started,
        // A limit or deadline left it unread: try again next time, no backoff.
        retry,
        verified: result.verified === true,
        addressedToUser: result.verified === true && result.addressedToUser === true,
        reasons: [...(result.reasons ?? [])],
        fingerprint: fingerprint(message.text),
        account: String(entry.account ?? ''),
        identity: result.identity ?? '',
        checkedAt: result.checkedAt ?? null,
        evidenceAt: result.evidenceAt ?? null,
        personalReplyObserved: result.personalReplyObserved === true,
        sender: typeof result.sender === 'string' ? result.sender : ''
      })
    // What still needs a read: no usable result yet. Kept as they are (not read again): a verified
    // result still bound (same body and account) and under 30 minutes old, and a failure inside its
    // backoff. Anything new (never read, or its body or account changed) is read now; re-reads of the
    // rest wait for minReadIntervalMs since the last read.
    const usable = (hit, entry, message) =>
      hit.fingerprint === fingerprint(message.text) &&
      hit.account === String(entry.account ?? '') &&
      (hit.verified ? Number.isFinite(hit.checkedAt) && fresh(hit.checkedAt, started) : !hit.retry && started - hit.attemptAt < failureBackoffMs)
    const isNew = (hit, entry, message) => !hit || hit.retry || hit.fingerprint !== fingerprint(message.text) || hit.account !== String(entry.account ?? '')
    let anyNew = false
    const items = []
    for (const { entry, messages } of candidates(Array.isArray(cases) ? cases : [], started)) {
      const need = []
      for (const message of messages) {
        const hit = cache.get(cacheKey(entry, message))
        if (hit && usable(hit, entry, message)) next.set(cacheKey(entry, message), hit)
        else {
          if (isNew(hit, entry, message)) anyNew = true
          need.push({ message, hit })
        }
      }
      if (need.length > 0) items.push({ entry, need })
    }
    const backingOff = items.length > 0 && started < blockedUntil
    const readNow = items.length > 0 && !backingOff && (anyNew || lastReadAt === null || started - lastReadAt >= minReadIntervalMs)
    if (backingOff) {
      // chathub kept failing: not started, not even for a new candidate (unverified until then).
      for (const { entry, need } of items) {
        for (const { message, hit } of need) {
          if (hit && !isNew(hit, entry, message)) next.set(cacheKey(entry, message), hit)
          else record(entry, message, unverified('chathub_backoff'), true)
        }
      }
      items.length = 0
    } else if (!readNow) {
      // Too soon to read again: earlier results stay as they were (the verifier still checks them).
      for (const { entry, need } of items) for (const { message, hit } of need) if (hit) next.set(cacheKey(entry, message), hit)
      items.length = 0
    } else if (items.length > 0) {
      lastReadAt = started
    }
    let reader = null
    let launchReason = null
    let budget = maxMessages
    let calls = 0
    let sessionTried = false
    let sessionAnswered = false
    let tooLarge = false
    const readKeys = []
    try {
      for (const { entry, need } of items) {
        if (tooLarge) {
          for (const { message } of need) record(entry, message, unverified('mcp_response_too_large'))
          continue
        }
        const messages = need.map((item) => item.message)
        const request = requestFor(entry)
        const take = request && calls < maxCases ? messages.slice(0, Math.max(0, budget)) : []
        for (const message of messages.slice(take.length)) record(entry, message, unverified(request ? 'not_checked_limit' : 'request_identity_invalid'), Boolean(request))
        if (take.length === 0) continue
        budget -= take.length
        calls += 1
        const remaining = started + deadlineMs - now()
        if (remaining <= 0) {
          for (const message of take) record(entry, message, unverified('mcp_deadline_exceeded'), true)
          continue
        }
        if (!reader && launchReason === null) {
          sessionTried = true
          const resolved = resolveLaunch()
          if (resolved?.ok) reader = createReader(resolved.launch)
          else launchReason = resolved?.reason ?? 'chathub_not_configured'
        }
        if (!reader) {
          for (const message of take) record(entry, message, unverified(launchReason))
          continue
        }
        let results
        try {
          const wire = await reader.call(request.tool, request.args, Math.min(callTimeoutMs, remaining))
          sessionAnswered = true
          const at = now()
          results = entry.source === 'mail' ? verifyMailEvidence(entry, take, wire, at) : verifyChatEvidence(entry, take, wire, at)
        } catch (error) {
          const code = typeof error?.code === 'string' && error.code.startsWith('mcp_') ? error.code : 'mcp_read_failed'
          if (code === 'mcp_response_too_large') tooLarge = true
          results = new Map(take.map((m) => [m.id, unverified(code)]))
        }
        for (const message of take) {
          record(entry, message, results.get(message.id) ?? unverified('mcp_original_missing'))
          readKeys.push([entry, message])
        }
      }
      // Too much from chathub: nothing read in this session is trusted.
      if (tooLarge) for (const [entry, message] of readKeys) record(entry, message, unverified('mcp_response_too_large'))
    } finally {
      await reader?.close().catch(() => {})
      if (sessionTried) {
        if (sessionAnswered && !tooLarge) {
          failedSessions = 0
          blockedUntil = 0
        } else {
          failedSessions += 1
          blockedUntil = started + CHATHUB_BACKOFF_MS[Math.min(failedSessions, CHATHUB_BACKOFF_MS.length) - 1]
        }
      }
      if (generation === latest) {
        cache = next
        running = 0
      }
    }
    const values = [...next.values()]
    const summary = { checked: values.length, verified: values.filter((v) => v.verified).length, calls }
    // Counts only: no ids, no bodies, no definition.
    log(`chathub evidence: ${summary.checked} checked, ${summary.verified} verified, ${calls} reads`)
    return summary
  }

  /** The cached result, only while every binding still holds; otherwise unverified with a reason. */
  function verifier(entry, message) {
    if (running !== 0) return unverified('evidence_refreshing')
    const hit = cache.get(cacheKey(entry, message))
    if (!hit) return unverified('not_checked')
    if (!hit.verified) return unverified(...hit.reasons)
    if (hit.fingerprint !== fingerprint(message.text)) return unverified('original_body_changed')
    if (hit.account !== String(entry.account ?? '')) return unverified('owner_changed')
    if (!Number.isFinite(hit.checkedAt) || !fresh(hit.checkedAt, now())) return unverified('mcp_evidence_stale')
    return {
      verified: true,
      addressedToUser: hit.addressedToUser,
      reasons: [...hit.reasons],
      evidenceAt: hit.evidenceAt,
      personalReplyObserved: hit.personalReplyObserved,
      sender: hit.sender
    }
  }

  return { prepare, verifier }
}
