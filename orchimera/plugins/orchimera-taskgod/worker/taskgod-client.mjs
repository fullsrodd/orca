// TaskGod API client. Config lives in the plugin's storage (api, web) and secrets (token); the first
// run imports Orchimera's dot-taskgod.json so the existing connection carries over.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { legacyUserDataPath } from '../shared/legacy-user-data.mjs'
import { parseTaskGodTasks } from './deadline-reminders.mjs'

const TIMEOUT_MS = 20_000
/** The task list (Orchimera's dot reader): 15 s per read, at most one read every 5 minutes. */
const TASKS_TIMEOUT_MS = 15_000
const TASKS_EVERY_MS = 5 * 60_000
const DEFAULT_WEB = 'https://taskgod.vercel.app'
/** The old Orchimera app's userData on this machine (null when it cannot be named); see legacy-user-data.mjs. */
export const ORCHIMERA_USER_DATA = legacyUserDataPath()

export class TaskGodError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** Orchimera's TaskGod connection, if this machine has one. dir: the old userData (tests). */
export function readOrchimeraTaskGodConfig(dir = ORCHIMERA_USER_DATA) {
  if (!dir) {
    return null
  }
  const file = readJson(join(dir, 'dot-taskgod.json'))
  if (!file) {
    return null
  }
  let token = file.token ?? ''
  if (file.tokenFile) {
    try {
      token = readFileSync(file.tokenFile, 'utf8').trim()
    } catch {
      token = ''
    }
  }
  return file.api && token ? { api: file.api, web: file.web ?? DEFAULT_WEB, token } : null
}

/** Orchimera's stable computer id, so TaskGod keeps seeing this machine as the same host. */
export function readOrchimeraComputerId(dir = ORCHIMERA_USER_DATA) {
  if (!dir) {
    return null
  }
  return readJson(join(dir, 'dot-link.json'))?.computerId ?? null
}

/** The imported connection when storage has none: Orchimera's file, then TASKGOD_API/TASKGOD_TOKEN. */
function importConnection() {
  return (
    readOrchimeraTaskGodConfig() ??
    (process.env.TASKGOD_API && process.env.TASKGOD_TOKEN
      ? { api: process.env.TASKGOD_API, web: process.env.TASKGOD_WEB ?? DEFAULT_WEB, token: process.env.TASKGOD_TOKEN }
      : null)
  )
}

/** The token never leaves this file: any text that could carry it is cleaned first. */
function redact(text, token) {
  const value = String(text ?? '')
  return token ? value.split(token).join('***') : value
}

/** options (tests): fetch, importConnection. */
export function createTaskGodClient(orca, options = {}) {
  const fetchImpl = options.fetch ?? fetch
  const importExisting = options.importConnection ?? importConnection
  let config = null
  let lastTasks = null

  async function load() {
    if (config) {
      return config
    }
    const stored = (await orca.host.call('storage.get', { key: 'connection' }))?.value
    const token = (await orca.host.call('secrets.get', { key: 'token' }).catch(() => null))?.value
    if (stored?.api && token) {
      config = { api: stored.api.replace(/\/+$/, ''), web: stored.web ?? DEFAULT_WEB, token }
      return config
    }
    const imported = importExisting()
    if (!imported) {
      return null
    }
    // Without an OS key store the token stays in memory and is imported again on the next start.
    try {
      await orca.host.call('secrets.set', { key: 'token', value: imported.token })
      await orca.host.call('storage.set', { key: 'connection', value: { api: imported.api, web: imported.web } })
    } catch (error) {
      orca.log(`token kept in memory only: ${error.message}`)
    }
    orca.log(`imported the TaskGod connection (${imported.api})`)
    config = { ...imported, api: imported.api.replace(/\/+$/, '') }
    return config
  }

  async function configure(input) {
    const api = typeof input?.api === 'string' ? input.api.trim().replace(/\/+$/, '') : ''
    const web = typeof input?.web === 'string' && input.web.trim() ? input.web.trim().replace(/\/+$/, '') : DEFAULT_WEB
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (!/^https?:\/\//.test(api)) throw new TaskGodError(0, 'invalid_api', 'TaskGodの接続先が不正です')
    const previous = await load().catch(() => null)
    if (!token && !previous?.token) throw new TaskGodError(0, 'token_required', '個人トークンを入力してください')
    if (token) await orca.host.call('secrets.set', { key: 'token', value: token })
    await orca.host.call('storage.set', { key: 'connection', value: { api, web } })
    config = { api, web, token: token || previous.token }
    return { api, web }
  }

  async function requestAt(prefix, method, path, opts = {}) {
    const c = await load()
    if (!c) {
      throw new TaskGodError(0, 'unconfigured', 'TaskGod の接続が未設定です')
    }
    const headers = { Authorization: `Bearer ${c.token}`, Accept: 'application/json' }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    // Only the person's own screen (the phone's ledger) sends as the person; agent tools never do.
    if (opts.asPerson) {
      headers['X-Ledger-As'] = 'person'
    }
    if (opts.actor) {
      headers['X-Ledger-Agent'] = opts.actor.agent
      headers['X-Ledger-Session'] = opts.actor.session
      if (opts.actor.model) {
        headers['X-Ledger-Model'] = opts.actor.model
      }
    }
    const response = await fetchImpl(`${c.api}${prefix}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    const text = await response.text()
    let body = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
    if (!response.ok) {
      throw new TaskGodError(
        response.status,
        body?.code ?? 'http_error',
        body?.error ?? `TaskGod ${response.status}`
      )
    }
    return body
  }

  /**
   * The owner's open tasks (`GET /api/tasks`), read at most every five minutes; in between the last
   * result stands (fresh: false). { kind: 'ok', tasks, at } | { kind: 'unconfigured' | 'unavailable', error, at }.
   * Errors never carry the token.
   */
  async function readTasks(now) {
    if (lastTasks && now - lastTasks.at < TASKS_EVERY_MS) {
      return { result: lastTasks, fresh: false }
    }
    lastTasks = await fetchTasks(now)
    return { result: lastTasks, fresh: true }
  }

  async function fetchTasks(now) {
    let c
    try {
      c = await load()
    } catch {
      c = null
    }
    if (!c) {
      return { kind: 'unconfigured', error: 'TaskGod の接続が未設定です', at: now }
    }
    try {
      const response = await fetchImpl(`${c.api}/api/tasks`, {
        headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TASKS_TIMEOUT_MS)
      })
      if (!response.ok) {
        const reason = response.status === 401 ? 'トークンが無効です' : `HTTP ${response.status}`
        return { kind: 'unavailable', error: `TaskGod: ${reason}`, at: now }
      }
      return { kind: 'ok', tasks: parseTaskGodTasks(await response.json()), at: now }
    } catch (error) {
      const reason = redact(error instanceof Error ? error.message : String(error), c.token)
      return { kind: 'unavailable', error: `TaskGod: ${reason.slice(0, 120)}`, at: now }
    }
  }

  return {
    load,
    configure,
    status: async () => {
      const c = await load()
      if (!c) return { ok: false, error: 'TaskGod の接続が未設定です', checkedAt: Date.now() }
      try {
        await requestAt('/api/ledger', 'GET', '/attention')
        return { ok: true, api: c.api, web: c.web, checkedAt: Date.now() }
      } catch (error) {
        return { ok: false, api: c.api, web: c.web, error: error instanceof Error ? error.message : String(error), checkedAt: Date.now() }
      }
    },
    webUrl: async (path) => {
      const c = await load()
      if (!c) throw new TaskGodError(0, 'unconfigured', 'TaskGod の接続が未設定です')
      return `${c.web}${path}`
    },
    readTasks,
    reset: () => {
      config = null
      lastTasks = null
    },
    requestAt,
    request: (method, path, opts) => requestAt('/api/ledger', method, path, opts)
  }
}
