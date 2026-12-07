// Finds an agent session's transcript by its session id: Claude's `<id>.jsonl` under a projects
// folder, Codex's `rollout-…-<id>.jsonl` under sessions. Orca-managed homes live in its userData.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

const home = process.env.ORCHIMERA_HOME || userInfo().homedir
const found = new Map()
const SAFE_ID = /^[A-Za-z0-9-]{8,80}$/

function roots(agent) {
  const userData = process.env.ORCA_USER_DATA_PATH
  const list =
    agent === 'codex'
      ? [process.env.CODEX_HOME && join(process.env.CODEX_HOME, 'sessions'), join(home, '.codex', 'sessions')]
      : [join(home, '.claude', 'projects')]
  return [...list, userData].filter((dir) => dir && existsSync(dir))
}

function findIn(root, pattern) {
  return new Promise((resolve) => {
    execFile('/usr/bin/find', [root, '-maxdepth', '8', '-type', 'f', '-name', pattern], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) =>
      resolve((stdout || '').split('\n').find(Boolean) ?? null)
    )
  })
}

export async function transcriptFor(agent, sessionId) {
  if (!SAFE_ID.test(sessionId ?? '')) {
    return null
  }
  const key = `${agent}:${sessionId}`
  const cached = found.get(key)
  if (cached && existsSync(cached)) {
    return cached
  }
  const pattern = agent === 'codex' ? `rollout-*${sessionId}.jsonl` : `${sessionId}.jsonl`
  for (const root of roots(agent)) {
    const path = await findIn(root, pattern)
    if (path) {
      found.set(key, path)
      return path
    }
  }
  return null
}
