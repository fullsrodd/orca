import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DEFAULT_PORT = 10_100
const PROBE_TIMEOUT_MS = 1_000
const STALE_QUOTA_MS = 6 * 60 * 60 * 1_000

function parsePort(raw) {
  try {
    const value = JSON.parse(raw)
    return Number.isSafeInteger(value?.port) && value.port > 0 && value.port <= 65_535
      ? value.port
      : null
  } catch {
    return null
  }
}

function parseQuota(raw, now) {
  try {
    const value = JSON.parse(raw)
    if (!value?.quotas || typeof value.quotas !== 'object') {
      return null
    }
    const rows = Object.values(value.quotas).filter(
      (row) =>
        row &&
        typeof row === 'object' &&
        Number.isFinite(row.weeklyPercent) &&
        Number.isFinite(row.updatedAt)
    )
    if (rows.length === 0) {
      return null
    }
    const newest = rows.reduce((left, right) => (left.updatedAt >= right.updatedAt ? left : right))
    return {
      weeklyPercent: Math.max(0, Math.min(100, newest.weeklyPercent)),
      updatedAt: newest.updatedAt,
      stale: now - newest.updatedAt > STALE_QUOTA_MS
    }
  } catch {
    return null
  }
}

function unavailable(installed, quota) {
  return { installed, connection: installed ? 'stopped' : 'unknown', version: null, port: null, quota }
}

export async function readOpenCodexStatus({
  homeDirectory = homedir(),
  readText = (path) => readFile(path, 'utf8'),
  fetchImpl = fetch,
  now = Date.now()
} = {}) {
  const directory = join(homeDirectory, '.opencodex')
  let installed = false
  let port = DEFAULT_PORT
  try {
    const persistedPort = parsePort(await readText(join(directory, 'runtime-port.json')))
    installed = true
    if (persistedPort !== null) {
      port = persistedPort
    }
  } catch {
    // The default-port probe still discovers a source install without a runtime marker.
  }

  let quota = null
  try {
    quota = parseQuota(await readText(join(directory, 'codex-quota-cache.json')), now)
  } catch {
    // Missing or unreadable usage is unknown, never zero.
  }

  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/readyz`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    if (!response.ok) {
      return unavailable(installed, quota)
    }
    const body = await response.json()
    if (!body || typeof body !== 'object' || body.service !== 'opencodex') {
      return unavailable(installed, quota)
    }
    return {
      installed: true,
      connection: 'connected',
      version: typeof body.version === 'string' ? body.version : null,
      port,
      quota
    }
  } catch {
    return unavailable(installed, quota)
  }
}

export function presentOpenCodexStatus(status) {
  const quota = status.quota
  const usageText = quota
    ? quota.stale
      ? '利用率は古いため不明'
      : `週次 ${Math.round(quota.weeklyPercent)}%使用`
    : '利用率不明'
  if (status.connection === 'connected') {
    return {
      text: `OpenCodex: ${quota && !quota.stale ? `${Math.round(quota.weeklyPercent)}%` : '接続中'}`,
      tone: quota && !quota.stale && quota.weeklyPercent >= 90 ? 'warning' : 'success',
      tooltip: `OpenCodex 接続中${status.version ? ` v${status.version}` : ''}・${usageText}。Codexアカウント別の制限は本家Orcaの利用状況に表示されます。`
    }
  }
  return {
    text: status.connection === 'stopped' ? 'OpenCodex: 停止中' : 'OpenCodex: 不明',
    tone: 'warning',
    tooltip: `${status.connection === 'stopped' ? 'OpenCodexは見つかりましたが接続できません。' : 'OpenCodexの設置・接続状態を取得できません。'} ${usageText}。`
  }
}
