// The old dot's received-request notice ("本人宛メッセージ（取得済み）"), decided by code from the case
// ledger, behind a trust boundary. Ported from Orchimera's dot (src/main/dot/):
//   dot-notification-evidence.ts notificationEligibility (the blocking reasons) and
//   receivedNotification (the wording); dot-case-reminders.ts received-request (one notice per
//   evidence message, quiet hours hold it); dot-case-ownership.ts isDelegated1lcInquiry.
//
// Who a message was addressed to, and whether the owner's identity was checked, comes ONLY from an
// identityVerifier. The default one says "identity_unverified" for everything, because the (a)
// route has no public path that can verify the source's recipient id against the owner's id. So
// in the running worker no received-request notice goes out. A Bot's own addressedToUser is kept in
// the ledger as addressedToUserClaim and is never used here. A replacement verifier can only be
// passed in code (tests); nothing in input, env, storage or settings selects one.
// reply / reply-1bd / wait-3bd are not ported (not migrated yet): in the old code they need
// upstreamLatestVerified, which no production path set.
import { isMentionDigestRoom } from './case-ledger.mjs'
import { isQuietHour } from './deadline-reminders.mjs'

const HOUR = 3_600_000
const COLLECTION_FRESH_MS = 30 * 60_000
const RECENT_MS = 24 * HOUR
export const RECEIVED_TITLE = '本人宛メッセージ（取得済み）'

/** The default and only production verifier: nothing can be verified on the (a) route. */
export function unverifiedIdentity() {
  return { verified: false, reason: 'identity_unverified' }
}

/** The old dot's 1LC delegated inquiry: document requests the owner delegated (dot-case-ownership.ts). */
export function isDelegated1lcInquiry(entry, message) {
  if (!['mail', 'chat'].includes(entry.source) || message.fromMe) {
    return false
  }
  const text = String(message.text ?? '').normalize('NFKC')
  const identity = `${entry.title} ${message.sender} ${text}`.normalize('NFKC')
  return (
    /^\s*【資料請求】が届きました/.test(text) &&
    /氏名\s*[:：]/.test(text) &&
    /返信先\s*[:：]/.test(text) &&
    /(?:対象|検索条件)\s*[:：]/.test(text) &&
    /(?:\b1lcinc\.com\b|【1LC】資料請求)/i.test(identity)
  )
}

/** The old wording: a bounded receipt, never a claim that the owner still has to reply. */
export function receivedNotification(title, message) {
  return `${title}で${message.sender}から本人宛メッセージを取得しました。\n${message.text}\n（取得済み本文の通知です。原サービスの最新同期・返信状況は未確認です。）`
}

/**
 * Why one inbound message may not be notified (old reason names), [] when it may.
 * identityVerifier(entry, message) → { verified: true, addressedToUser: boolean } | { verified: false }.
 * A verified result may also carry what the evidence itself says (chathub-evidence.mjs):
 * evidenceAt (the message's time there), personalReplyObserved (a later message by the owner
 * there) and sender; when given, they are used instead of the ledger's (as the old dot did).
 */
export function receivedRequestReasons(entry, message, { now, identityVerifier = unverifiedIdentity }) {
  return check(entry, message, now, verifiedIdentity(identityVerifier, entry, message))
}

function verifiedIdentity(identityVerifier, entry, message) {
  try {
    return identityVerifier(entry, message)
  } catch {
    return null
  }
}

function check(entry, message, now, identity) {
  const reasons = []
  const evidence = identity?.verified === true ? identity : null
  if (identity?.verified !== true) {
    reasons.push('authenticated_identity_unverified')
  }
  if (!String(message.text ?? '').trim()) {
    reasons.push('full_text_missing')
  }
  // The ledger's own receipt time stands for the old collection time.
  if (!Number.isFinite(message.submittedAt) || message.submittedAt > now || now - message.submittedAt > COLLECTION_FRESH_MS) {
    reasons.push('collection_stale')
  }
  if (message.fromMe || identity?.verified !== true || identity.addressedToUser !== true) {
    reasons.push('personal_addressee_unverified')
  }
  if (isDelegated1lcInquiry(entry, message)) {
    reasons.push('delegated_1lc_inquiry')
  }
  if (entry.messages.some((other) => other.fromMe && other.at >= message.at) || evidence?.personalReplyObserved === true) {
    reasons.push('personal_reply_observed')
  }
  // Never "current" on this route (no upstreamLatestVerified): older than 24 h, or in the future, waits.
  // The evidence's own time when it gives one (the old dot judged by the authenticated read).
  const at = Number.isFinite(evidence?.evidenceAt) ? evidence.evidenceAt : message.at
  if (!Number.isFinite(at) || at > now || now - at > RECENT_MS) {
    reasons.push('historical_request_current_state_unknown')
  }
  return [...new Set(reasons)]
}

export const receivedKey = (message) => `received-request:${message.id}`

/**
 * The messages worth reading evidence for: inbound mail/chat messages not yet notified (no
 * received-request record in `fired`, Map caseId → fired keys) that no ledger-only reason stops
 * (no text, collection older than 30 minutes, 1LC, a later reply in the ledger, older than 24 hours
 * or in the future by the ledger's time; the owner's own; Mention digest rooms). Only what the
 * evidence could still decide is left. Returns cases with just those messages ([] when none).
 */
export function receivedRequestCandidates(cases, { now, fired = new Map() }) {
  // As if identity and addressee were proven: what is left is what the ledger alone decides.
  const assumed = { verified: true, addressedToUser: true }
  const picked = []
  for (const entry of cases) {
    if (!['mail', 'chat'].includes(entry?.source) || !Array.isArray(entry.messages) || (entry.source === 'chat' && isMentionDigestRoom(entry.title))) {
      continue
    }
    const done = new Set(fired.get(entry.id) ?? [])
    const messages = entry.messages.filter((message) => !message.fromMe && !done.has(receivedKey(message)) && check(entry, message, now, assumed).length === 0)
    if (messages.length > 0) picked.push({ ...entry, messages })
  }
  return picked
}

/**
 * The received-request notices due now: one per evidence message, never one already in `fired`
 * (Map caseId → fired keys). Quiet hours (23:00-6:59) send none.
 */
export function receivedRequestNotices(cases, { now, hour, fired = new Map(), identityVerifier = unverifiedIdentity }) {
  if (isQuietHour(hour)) {
    return []
  }
  const notices = []
  for (const entry of cases) {
    if (!['mail', 'chat'].includes(entry.source) || (entry.source === 'chat' && isMentionDigestRoom(entry.title))) {
      continue
    }
    const done = new Set(fired.get(entry.id) ?? [])
    for (const message of entry.messages) {
      if (message.fromMe || done.has(receivedKey(message))) continue
      const identity = verifiedIdentity(identityVerifier, entry, message)
      if (check(entry, message, now, identity).length === 0) {
        // The evidence's sender when it gives one, not the Bot's.
        const sender = typeof identity.sender === 'string' && identity.sender ? identity.sender : message.sender
        notices.push({ caseId: entry.id, keys: [receivedKey(message)], title: RECEIVED_TITLE, text: receivedNotification(entry.title, { ...message, sender }) })
      }
    }
  }
  return notices
}
