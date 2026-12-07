const ITEM_STATUSES = new Set(['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled'])
const DISPOSITIONS = new Set(['needs_user', 'external_wait', 'owned_work', 'alert', 'fyi', 'done'])
const LIVE_WORKERS = new Set(['working', 'unknown'])
const ENDED_WORKERS = new Set(['completed', 'failed', 'stopped'])

const text = (value, limit = 8_000) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
const record = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const array = (value) => (Array.isArray(value) ? value : [])

function normalizedDecision(value) {
  const input = record(value)
  const question = text(input.question, 500)
  const options = array(input.options)
    .map((entry) => {
      const option = record(entry)
      const label = text(option.label, 150)
      return label ? { label, ...(text(option.detail, 500) ? { detail: text(option.detail, 500) } : {}) } : null
    })
    .filter(Boolean)
    .slice(0, 8)
  const recommended = Number.isInteger(input.recommended) && input.recommended >= 0 && input.recommended < options.length
    ? input.recommended
    : undefined
  return question
    ? { question, options, ...(recommended === undefined ? {} : { recommended }) }
    : null
}

function noChange(...reasons) {
  return {
    notification: 'quiet',
    itemAction: 'none',
    reasons: reasons.filter(Boolean)
  }
}

function itemAction(currentStatus, desiredStatus) {
  if (currentStatus && currentStatus !== 'done' && currentStatus !== 'canceled') return 'set'
  return desiredStatus === 'waiting' || desiredStatus === 'needs_you' ? 'add_then_set' : 'add'
}

/**
 * Converts one already-reviewed source material into an Orca Bot Item transition proposal.
 * Classification remains the bot's job; this function only enforces evidence and status rules.
 */
export function planCaseTransition(input) {
  const value = record(input)
  const material = record(value.material)
  const disposition = text(value.disposition, 40)
  if (material.eligible !== true || !text(material.evidenceId, 200)) {
    return noChange('evidence_not_eligible')
  }
  if (!DISPOSITIONS.has(disposition)) {
    return noChange('unknown_disposition')
  }

  const title = text(value.title ?? material.title, 200)
  const comment = text(value.comment ?? material.quote, 8_000)
  const currentStatus = ITEM_STATUSES.has(value.currentStatus) ? value.currentStatus : null
  const base = {
    evidenceId: text(material.evidenceId, 200),
    title,
    comment,
    reasons: [`disposition:${disposition}`]
  }

  if (disposition === 'fyi') {
    return { ...base, notification: 'quiet', itemAction: 'none' }
  }
  if (disposition === 'done') {
    return currentStatus && currentStatus !== 'done' && currentStatus !== 'canceled'
      ? { ...base, notification: 'quiet', itemAction: 'set', status: 'done' }
      : { ...base, notification: 'quiet', itemAction: 'none' }
  }
  if (disposition === 'external_wait') {
    const wait = text(value.wait, 200)
    return wait
      ? {
          ...base,
          notification: 'quiet',
          itemAction: itemAction(currentStatus, 'waiting'),
          status: 'waiting',
          note: wait
        }
      : noChange('external_wait_missing_note')
  }
  if (disposition === 'owned_work') {
    return {
      ...base,
      notification: 'quiet',
      itemAction: itemAction(currentStatus, 'working'),
      status: 'working'
    }
  }
  if (disposition === 'needs_user') {
    const decision = normalizedDecision(value.decision)
    return {
      ...base,
      notification: 'notify',
      itemAction: itemAction(currentStatus, 'needs_you'),
      status: 'needs_you',
      ...(decision ? { decision } : {})
    }
  }

  const track = value.track === true
  return {
    ...base,
    notification: 'notify',
    itemAction: track ? (currentStatus ? 'set' : 'add') : 'none',
    ...(track ? { status: 'planned' } : {})
  }
}

/**
 * Reconciles an Item with linked worker observations without treating loss of contact as death.
 * It never closes an item unless doneMeansSatisfied is explicitly true.
 */
export function reconcileTrackedItem(input) {
  const value = record(input)
  const status = ITEM_STATUSES.has(value.status) ? value.status : null
  if (!status) return { action: 'inspect', notification: 'quiet', reasons: ['invalid_status'] }
  if (status === 'done' || status === 'canceled') {
    return { action: 'none', notification: 'quiet', status, reasons: ['item_closed'] }
  }

  const decision = normalizedDecision(value.decision)
  if (decision) {
    return {
      action: 'set',
      notification: 'notify',
      status: 'needs_you',
      decision,
      reasons: ['owner_decision_required']
    }
  }

  const wait = text(value.externalWait, 200)
  if (wait) {
    return {
      action: 'set',
      notification: 'quiet',
      status: 'waiting',
      note: wait,
      reasons: ['external_wait']
    }
  }

  const workers = array(value.workers)
    .map((entry) => text(record(entry).state, 40))
    .filter((state) => LIVE_WORKERS.has(state) || ENDED_WORKERS.has(state))
  if (workers.some((state) => LIVE_WORKERS.has(state))) {
    return {
      action: status === 'working' ? 'none' : 'set',
      notification: 'quiet',
      status: 'working',
      reasons: workers.includes('unknown') ? ['worker_unverifiable_not_exited'] : ['worker_live']
    }
  }

  if (value.doneMeansSatisfied === true) {
    return {
      action: 'done',
      notification: 'quiet',
      status: 'done',
      reasons: ['done_means_verified']
    }
  }
  if (workers.length > 0) {
    return {
      action: 'follow_up',
      notification: 'quiet',
      status: 'working',
      reasons: workers.includes('failed') || workers.includes('stopped')
        ? ['worker_ended_without_done_means']
        : ['worker_completed_done_means_unverified']
    }
  }
  return {
    action: 'inspect',
    notification: 'quiet',
    status,
    reasons: ['no_worker_evidence']
  }
}
