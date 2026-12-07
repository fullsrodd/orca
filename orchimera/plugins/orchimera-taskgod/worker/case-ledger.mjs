// The mail and chat case ledger: every mail thread and chat room the collector reports, with who
// spoke last. Ingest is code only (no classifier); a new message makes a case unclassified
// ("dirty") again. Nothing here notifies, classifies, collects or runs on a timer: it is the entry
// function and its storage, for the collection (Automation → Bot → chathub MCP) and the
// received-request notice that come later. Ported from Orchimera's dot
// (src/main/dot/dot-case-ledger.ts ingestDotCaseMessages, prune; dot-case-types.ts).
// reviewEvidence is never set here: it is reserved for authenticated review, never model output.

export const CASE_LEDGER_KEY = 'messageCases'
export const MESSAGES_PER_CASE = 30
export const MAX_CASES = 3000
const KEEP_CLOSED_MS = 30 * 24 * 3_600_000
const PENDING_ID_PREFIX = 'chathub-pending:'
const SOURCES = new Set(['mail', 'chat'])

export const caseIdOf = (source, key) => `${source}:${key}`

/** Matrix room/user ids (`!abc:server`, `@googlechat_1:server`) mean nothing to the person. */
export function isRawChatId(value) {
  const text = String(value ?? '')
  return /^[!@#][^\s:]+:\S+$/.test(text.trim()) || text.includes(':walkers.internal')
}

/** Chathub's "…-MENTIONS" rooms repeat other rooms' mentions: not cases of their own. */
export function isMentionDigestRoom(title) {
  return /-MENTIONS$/i.test(String(title ?? '').trim())
}

const isPendingId = (id) => String(id).startsWith(PENDING_ID_PREFIX)

/** A case the classifier has not judged at its latest message (classifier version 2). */
export function isCaseDirty(entry) {
  return entry.classifiedFor !== entry.lastMessageId || entry.classifierVersion !== 2
}

/** Orchimera's limits for collected messages (shared/rpc-contract/dot-signal-case-params.ts). */
export const CASE_MESSAGE_LIMITS = { key: 500, messageId: 500, title: 200, sender: 200, text: 2000, account: 256, link: 500, perCall: 200 }

/**
 * One collected message, checked strictly: { source: 'mail'|'chat', key, messageId (or id), at
 * (epoch ms or an ISO time), fromMe (true/false only), text } and optional title, sender (or
 * from), account, link, within the dot's limits. Anything else in the input (a state, a
 * classification, review evidence, …) is ignored: a submission never sets a case's state.
 * Returns { message } or { reasons } (never quoting the text).
 */
export function validateCaseMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { reasons: ['メッセージがオブジェクトではありません'] }
  }
  const reasons = []
  const L = CASE_MESSAGE_LIMITS
  const messageId = raw.messageId ?? raw.id
  const sender = raw.sender ?? raw.from
  const requiredText = (value, name, max) => {
    if (typeof value !== 'string' || value === '') reasons.push(`${name} がありません（空でない文字列）`)
    else if (value.length > max) reasons.push(`${name} が長すぎます（${max}文字まで）`)
  }
  const optionalText = (value, name, max) => {
    if (value === undefined || value === null) return
    if (typeof value !== 'string') reasons.push(`${name} が文字列ではありません`)
    else if (value.length > max) reasons.push(`${name} が長すぎます（${max}文字まで）`)
  }
  if (!SOURCES.has(raw.source)) reasons.push('source は chat か mail です')
  requiredText(raw.key, 'key', L.key)
  requiredText(messageId, 'messageId', L.messageId)
  if (typeof raw.fromMe !== 'boolean') reasons.push('fromMe がありません（true か false）')
  if (typeof raw.text !== 'string') reasons.push('text がありません（原文の文字列）')
  else if (raw.text.length > L.text) reasons.push(`text が長すぎます（${L.text}文字まで）`)
  let at = Number.NaN
  if (typeof raw.at === 'number') at = raw.at
  else if (typeof raw.at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(raw.at)) at = Date.parse(raw.at)
  if (!Number.isFinite(at)) reasons.push('at がありません（数値の時刻か ISO 形式の文字列）')
  optionalText(raw.title, 'title', L.title)
  optionalText(sender, 'sender', L.sender)
  optionalText(raw.account, 'account', L.account)
  optionalText(raw.link, 'link', L.link)
  // Optional, but when given it must be true or false (null and anything else is refused).
  if (raw.addressedToUser !== undefined && typeof raw.addressedToUser !== 'boolean') {
    reasons.push('addressedToUser は true か false です')
  }
  if (reasons.length) return { reasons }
  return {
    message: {
      source: raw.source,
      key: raw.key,
      messageId,
      title: raw.title ?? '',
      sender: sender ?? '',
      fromMe: raw.fromMe,
      at,
      text: raw.text,
      ...(raw.account ? { account: raw.account } : {}),
      ...(raw.link ? { link: raw.link } : {}),
      // The caller's own claim that the message was addressed to the owner: kept as an
      // unverified claim, never used to decide a notice (case-notices.mjs uses identityVerifier).
      ...(typeof raw.addressedToUser === 'boolean' ? { addressedToUserClaim: raw.addressedToUser } : {})
    }
  }
}

/** The fields a submission may carry, as given (for passing on to be checked again). */
export function pickCaseMessage(raw) {
  const keys = ['source', 'key', 'messageId', 'id', 'title', 'sender', 'from', 'fromMe', 'at', 'text', 'account', 'link', 'addressedToUser']
  return Object.fromEntries(keys.filter((key) => raw && raw[key] !== undefined).map((key) => [key, raw[key]]))
}

/**
 * A whole submission: { error } when it is not a list or over the per-call limit (nothing taken),
 * else { accepted: [{ index, message }], rejected: [{ index, reasons }] }.
 */
export function validateCaseBatch(messages) {
  if (!Array.isArray(messages)) return { error: 'messages は配列です' }
  if (messages.length > CASE_MESSAGE_LIMITS.perCall) {
    return { error: `1回に送れるのは${CASE_MESSAGE_LIMITS.perCall}件までです（${messages.length}件）。分けて送ってください` }
  }
  const accepted = []
  const rejected = []
  messages.forEach((raw, index) => {
    const checked = validateCaseMessage(raw)
    if (checked.message) accepted.push({ index, message: checked.message })
    else rejected.push({ index, reasons: checked.reasons })
  })
  return { accepted, rejected }
}

const normalize = (raw) => validateCaseMessage(raw).message ?? null

/** Messages into cases: one case per (source, key), at most 30 messages each, the person's own too. */
export function ingestCaseMessages(cases, messages, now) {
  return ingestCaseMessagesWithOutcome(cases, messages, now).cases
}

/**
 * The same, with what became of each message (by index): 'added' (new), 'updated' (a known
 * message whose text, sender or side changed), 'duplicate' (already there as it is),
 * 'mentionDigest' (a Mention digest room, never a case) or 'invalid'.
 */
export function ingestCaseMessagesWithOutcome(cases, messages, now) {
  const byId = new Map(cases.map((entry) => [entry.id, entry]))
  const outcome = []
  for (const raw of messages) {
    const checked = normalize(raw)
    // Messages here were already checked by the worker (validateCaseMessage drops a Bot's own
    // submittedAt / addressedToUserClaim), so the worker's receipt time and the claim pass through.
    const message = checked
      ? {
          ...checked,
          ...(typeof raw.addressedToUserClaim === 'boolean' && checked.addressedToUserClaim === undefined ? { addressedToUserClaim: raw.addressedToUserClaim } : {}),
          ...(Number.isFinite(raw.submittedAt) ? { submittedAt: raw.submittedAt } : {})
        }
      : checked
    if (!message) {
      outcome.push('invalid')
      continue
    }
    if (message.source === 'chat' && isMentionDigestRoom(message.title)) {
      outcome.push('mentionDigest')
      continue
    }
    const id = caseIdOf(message.source, message.key)
    const entry = byId.get(id) ?? {
      id,
      source: message.source,
      key: message.key,
      title: message.title,
      counterpart: message.fromMe ? '' : message.sender,
      lastMessageId: '',
      state: 'unclassified',
      importance: 0,
      summary: '',
      firedRules: [],
      updatedAt: now,
      messages: [],
      ...(message.account ? { account: message.account } : {})
    }
    const known = entry.messages.some((item) => item.id === message.messageId)
    const next = addMessage(entry, message, now)
    outcome.push(next === entry ? 'duplicate' : known ? 'updated' : 'added')
    byId.set(id, next)
  }
  return { cases: [...byId.values()], outcome }
}

/** What a stored message keeps beyond the dot's fields: the unverified claim and when it was taken. */
const extras = (message) => ({
  ...(typeof message.addressedToUserClaim === 'boolean' ? { addressedToUserClaim: message.addressedToUserClaim } : {}),
  ...(Number.isFinite(message.submittedAt) ? { submittedAt: message.submittedAt } : {})
})

function addMessage(entry, message, now) {
  const text = message.text
  const existing = entry.messages.find((item) => item.id === message.messageId)
  if (existing) {
    // A later report may carry the full text the first one lacked.
    if (text === existing.text && message.fromMe === existing.fromMe && message.sender === existing.sender) {
      return entry
    }
    const { classifiedFor: _dirty, ...rest } = entry
    return {
      ...rest,
      updatedAt: now,
      messages: entry.messages.map((item) => (item === existing ? { ...item, text, sender: message.sender, fromMe: message.fromMe, ...extras(message) } : item))
    }
  }
  const added = { id: message.messageId, fromMe: message.fromMe, at: message.at, sender: message.sender, text, ...extras(message) }
  // Why: the real message replaces the stand-in Chathub's room list gave for it.
  const kept = message.fromMe ? entry.messages : entry.messages.filter((item) => !(isPendingId(item.id) && item.at === message.at))
  const messages = [...kept, added].sort((a, b) => a.at - b.at).slice(-MESSAGES_PER_CASE)
  const latest = messages.at(-1) ?? added
  const { classifiedFor: _dirty, ...rest } = entry
  return {
    ...rest,
    messages,
    // Why: early chat cases were titled with the raw room id before names were resolved.
    title: !entry.title || entry.title === entry.key || isRawChatId(entry.title) ? message.title || entry.title : entry.title,
    lastMessageId: latest.id,
    updatedAt: now,
    ...(message.link && !entry.link ? { link: message.link } : {}),
    ...(message.fromMe
      ? { lastOutboundAt: Math.max(entry.lastOutboundAt ?? 0, message.at) }
      : {
          lastInboundAt: Math.max(entry.lastInboundAt ?? 0, message.at),
          // A named sender is not replaced by a later raw id the name lookup missed.
          counterpart: isRawChatId(message.sender) && entry.counterpart && !isRawChatId(entry.counterpart) ? entry.counterpart : message.sender
        })
  }
}

/** The dot's prune for mail and chat: no digest rooms, closed cases kept 30 days, newest 3000. */
export function pruneCases(cases, now) {
  return cases
    .filter((entry) => !(entry.source === 'chat' && isMentionDigestRoom(entry.title)))
    .filter((entry) => !(['done', 'fyi'].includes(entry.state) && entry.updatedAt < now - KEEP_CLOSED_MS))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CASES)
}

const emptyLedger = () => ({ version: 1, cases: [] })

// Reading a saved ledger checks every field the way the dot's zod schema did (dot-case-types.ts
// DotCaseSchema, its mail/chat part), plus what this plugin added (submittedAt,
// addressedToUserClaim on messages). Optional fields may be absent but never of another type (null
// included). Fields it does not know do not stop the read; as in the dot, whose read kept zod's
// parsed.data (dot-case-ledger.ts), they are dropped from what is saved next (stripLedger), at
// every level: the ledger, each case, each message, reviewEvidence and event.
const CASE_STATES = new Set(['unclassified', 'needs_reply', 'waiting_on_others', 'my_commitment', 'deadline', 'event', 'alert', 'fyi', 'done'])
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isString = (value) => typeof value === 'string'
// JSON keeps no NaN or Infinity, so a saved number is always finite.
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const isBoolean = (value) => typeof value === 'boolean'
const optional = (check) => (value) => value === undefined || check(value)
const oneOf = (values) => (value) => values.includes(value)
const arrayOf = (check) => (value) => Array.isArray(value) && value.every(check)
const shape = (fields) => Object.assign((value) => isObject(value) && Object.entries(fields).every(([key, check]) => check(value[key])), { fields })
/** Keeps only the known fields (present ones), as zod's parse output did. */
const pick = (check, value) => Object.fromEntries(Object.keys(check.fields).filter((key) => value[key] !== undefined).map((key) => [key, value[key]]))

const storedMessage = shape({
  id: isString,
  fromMe: isBoolean,
  at: isNumber,
  sender: isString,
  text: isString,
  submittedAt: optional(isNumber),
  addressedToUserClaim: optional(isBoolean)
})
const storedEvent = shape({
  calendarId: isString,
  start: isString,
  end: isString,
  allDay: isBoolean,
  status: isString,
  attendees: isNumber,
  organizer: optional(isString),
  organizerSelf: optional(isBoolean),
  selfResponse: optional(isString),
  htmlLink: optional(isString),
  updated: isString,
  previousStart: optional(isString),
  previousEnd: optional(isString),
  previousStatus: optional(isString),
  seeded: optional(isBoolean)
})
const storedReviewEvidence = shape({
  fingerprint: isString,
  notificationScope: optional(oneOf(['current', 'received'])),
  reasons: optional(arrayOf(isString)),
  checkedAt: isNumber,
  fullText: isBoolean,
  historyComplete: isBoolean,
  identityVerified: isBoolean,
  upstreamLatestVerified: isBoolean,
  owner: oneOf(['user', 'other', 'unknown']),
  evidenceMessageId: optional(isString),
  dueKind: optional(oneOf(['promise', 'external', 'internal', 'unknown'])),
  due: optional(isString)
})
const storedCase = shape({
  id: isString,
  // This ledger holds mail and chat only (the dot's other sources live elsewhere).
  source: (value) => SOURCES.has(value),
  key: isString,
  title: isString,
  counterpart: isString,
  account: optional(isString),
  link: optional(isString),
  lastInboundAt: optional(isNumber),
  lastOutboundAt: optional(isNumber),
  lastMessageId: isString,
  state: (value) => CASE_STATES.has(value),
  due: optional(isString),
  importance: isNumber,
  summary: isString,
  commitment: optional(isString),
  eventCaseId: optional(isString),
  classifiedFor: optional(isString),
  classifiedAt: optional(isNumber),
  classifierVersion: optional(isNumber),
  reviewEvidence: optional(storedReviewEvidence),
  firedRules: arrayOf(isString),
  updatedAt: isNumber,
  messages: arrayOf(storedMessage),
  event: optional(storedEvent)
})

/** A ledger as it is saved: every case, message, reviewEvidence and event without unknown fields. */
export function stripLedger(ledger) {
  return {
    version: ledger.version,
    cases: ledger.cases.map((entry) => {
      const kept = pick(storedCase, entry)
      kept.messages = entry.messages.map((message) => pick(storedMessage, message))
      if (entry.reviewEvidence !== undefined) kept.reviewEvidence = pick(storedReviewEvidence, entry.reviewEvidence)
      if (entry.event !== undefined) kept.event = pick(storedEvent, entry.event)
      return kept
    })
  }
}

/** Whether a saved value is a ledger this module can use (and so may overwrite). */
export function validLedger(value) {
  return isObject(value) && value.version === 1 && arrayOf(storedCase)(value.cases)
}

/**
 * The ledger in the plugin storage ({ get(key), set(key, value) }), under its own key, apart from
 * the TaskGod and calendar record ('deadlines'). A record that is there but not a ledger is never
 * overwritten: reading it throws, as the dot refused to overwrite an invalid ledger.
 */
export function createCaseLedgerStore(storage, now = Date.now) {
  async function read() {
    const value = await storage.get(CASE_LEDGER_KEY)
    if (value === null || value === undefined) return emptyLedger()
    if (!validLedger(value)) throw new Error('Invalid case ledger; refusing to overwrite')
    return value
  }
  // Updates run one at a time (read, change, write), so concurrent submissions never drop each
  // other's messages. A failed update does not block the next.
  let queue = Promise.resolve()
  function update(change) {
    const run = queue.then(async () => {
      const current = await read()
      const at = now()
      // Unknown fields read from the saved ledger are not written back (as the dot did).
      const next = stripLedger({ ...current, cases: pruneCases(change(current.cases, at), at) })
      await storage.set(CASE_LEDGER_KEY, next)
      return next
    })
    queue = run.catch(() => {})
    return run
  }
  return {
    read,
    update,
    /** The entry point for collected messages: the saved ledger and each message's outcome. */
    async ingest(messages) {
      let outcome = []
      const next = await update((cases, at) => {
        const result = ingestCaseMessagesWithOutcome(cases, messages, at)
        outcome = result.outcome
        return result.cases
      })
      return { ...next, outcome }
    }
  }
}
