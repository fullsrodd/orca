// Which Orca workspace/terminal started this MCP server. Codex hands MCP servers a filtered
// environment, so when ours lacks the ORCA_* variables we read them from the agent process above us.
import { execFileSync } from 'node:child_process'

const KEYS = ['ORCA_WORKTREE_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_USER_DATA_PATH', 'CLAUDECODE', 'CODEX_HOME', 'CODEX_SANDBOX']
const MAX_DEPTH = 4

function processLine(pid) {
  try {
    return execFileSync('/bin/ps', ['-ww', '-E', '-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** Values may hold spaces ("Application Support"), so each runs until the next ` NAME=`. */
function envFrom(line) {
  const found = {}
  for (const key of KEYS) {
    const match = line.match(new RegExp(`(?:^|\\s)${key}=(.*?)(?=\\s[A-Za-z_][A-Za-z0-9_]*=|$)`))
    if (match) {
      found[key] = match[1]
    }
  }
  return found
}

let cached = null

export function agentContext() {
  if (cached) {
    return cached
  }
  const context = Object.fromEntries(KEYS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]))
  let pid = process.ppid
  for (let depth = 0; depth < MAX_DEPTH && pid > 1 && !context.ORCA_WORKTREE_ID; depth += 1) {
    const line = processLine(pid)
    if (!line) {
      break
    }
    const [ppid] = line.split(/\s+/, 1)
    for (const [key, value] of Object.entries(envFrom(line))) {
      context[key] ??= value
    }
    pid = Number(ppid)
  }
  cached = context
  return context
}

/** Environment for the `orca` CLI so it reaches the same Orca the agent runs in. */
export function cliEnv() {
  const { ORCA_USER_DATA_PATH } = agentContext()
  return ORCA_USER_DATA_PATH && !process.env.ORCA_USER_DATA_PATH
    ? { ...process.env, ORCA_USER_DATA_PATH }
    : process.env
}
