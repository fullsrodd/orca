// The person's production-site marks, read from `<ORCA_USER_DATA_PATH>/browser-production-sites.json`
// ({ "sites": [...] }, the file Orchimera's settings wrote). No other location is consulted.
// Unknown protection never reads as "no production sites": see createProductionSites.
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { siteHostOf } from './guard.mjs'

export const PRODUCTION_SITES_FILE = 'browser-production-sites.json'
const MAX_SITES = 200
const POLL_MS = 2_000

export function normalizeProductionSites(values) {
  const hosts = values.map((value) => (typeof value === 'string' ? siteHostOf(value) : '')).filter(Boolean)
  return [...new Set(hosts)].slice(0, MAX_SITES)
}

/** The profile's file path, or null when no explicit absolute profile is given. */
export function productionSitesPath(env = process.env) {
  const userData = env.ORCA_USER_DATA_PATH
  return typeof userData === 'string' && userData !== '' && isAbsolute(userData) ? join(userData, PRODUCTION_SITES_FILE) : null
}

/** { status: 'ok', sites } | { status: 'missing' } | { status: 'invalid', reason } */
export function readProductionSitesFile(path, readFile = readFileSync) {
  let text
  try {
    text = readFile(path, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? { status: 'missing' } : { status: 'invalid', reason: `read failed: ${error?.code ?? error?.message}` }
  }
  try {
    const parsed = JSON.parse(text)
    const list = parsed && typeof parsed === 'object' ? parsed.sites : undefined
    if (!Array.isArray(list)) {
      return { status: 'invalid', reason: 'no "sites" array' }
    }
    // One bad entry makes the whole file untrusted; only a real empty array clears the marks.
    const bad = list.findIndex((value) => typeof value !== 'string' || siteHostOf(value) === '')
    if (bad >= 0) {
      return { status: 'invalid', reason: `sites[${bad}] is not a valid site` }
    }
    return { status: 'ok', sites: normalizeProductionSites(list) }
  } catch (error) {
    return { status: 'invalid', reason: `parse failed: ${error.message}` }
  }
}

/**
 * Keeps the marks current. `sites()` is the reader the gate calls; `sites.unsafe()` is true while
 * the marks cannot be trusted (no explicit profile, or a corrupt file before any good read), and the
 * gate then treats every site as production. A corrupt or vanished file after a good read keeps the
 * last known marks. The timer is unref'd, and nothing is called after stop().
 */
export function createProductionSites({
  env = process.env,
  onChange = () => {},
  log = () => {},
  readFile = readFileSync,
  intervalMs = POLL_MS,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  const path = productionSitesPath(env)
  let current = []
  let known = false
  let unsafe = path === null
  let stopped = false
  let timer = null
  let lastProblem = ''
  let notified = 0

  const problem = (message) => {
    if (message !== lastProblem) {
      lastProblem = message
      log(`production sites: ${message}`)
    }
  }

  const notify = () => {
    if (stopped) {
      return
    }
    notified += 1
    try {
      onChange()
    } catch (error) {
      log(`production sites: onChange failed: ${error?.message}`)
    }
  }

  const poll = () => {
    if (stopped || path === null) {
      return
    }
    const before = JSON.stringify([current, unsafe])
    const result = readProductionSitesFile(path, readFile)
    if (result.status === 'ok') {
      current = result.sites
      known = true
      unsafe = false
      lastProblem = ''
    } else if (result.status === 'missing') {
      if (known) {
        problem('file disappeared; keeping the last known marks')
      } else {
        current = []
        unsafe = false
        known = true
      }
    } else {
      problem(`${result.reason}; ${known ? 'keeping the last known marks' : 'treating every site as production until it is readable'}`)
      unsafe = !known
    }
    if (JSON.stringify([current, unsafe]) !== before) {
      notify()
    }
  }

  const sites = () => current
  // Reader is handed to the gate before the service exists; the mark refresh is resolved lazily.
  sites.unsafe = () => unsafe

  return {
    sites,
    path,
    poll,
    start() {
      if (path === null) {
        problem('ORCA_USER_DATA_PATH is not an explicit absolute profile; treating every site as production')
        return
      }
      // The first read always reaches the marks already shown on open tabs, once.
      const before = notified
      poll()
      if (notified === before) notify()
      timer = setIntervalFn(poll, intervalMs)
      timer?.unref?.()
    },
    stop() {
      stopped = true
      if (timer !== null) {
        clearIntervalFn(timer)
        timer = null
      }
    }
  }
}

/** Wiring used by the worker: a change re-sends the mark on every open tab. `getService` is lazy. */
export function wireProductionSites({ getService, ...options }) {
  return createProductionSites({ ...options, onChange: () => getService()?.refreshProductionMarks() })
}
