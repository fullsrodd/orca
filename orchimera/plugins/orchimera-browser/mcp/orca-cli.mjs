// Runs the bundled `orca` CLI with --json and returns its `result`; the CLI is Orca's stable surface.
import { execFile } from 'node:child_process'
import { agentContext, cliEnv } from './agent-context.mjs'

const CLI = process.env.ORCHIMERA_ORCA_CLI || 'orca'

export class OrcaCliError extends Error {
  /** code: the CLI's own error code (e.g. browser_dialog_opened), when it gave one. */
  constructor(message, code) {
    super(message)
    if (code !== undefined) this.code = code
  }
}

/** Worktree selector for the agent that started this MCP server, when Orca launched it. */
export function worktreeArgs() {
  const id = agentContext().ORCA_WORKTREE_ID
  return id ? ['--worktree', `id:${id}`] : []
}

/**
 * options.signal: aborting it stops this call's own child process (execFile kills it by pid). Pass
 * it only for reads and waits; a command that may already have reached Orca is never stopped.
 */
export function runOrca(args, timeoutMs = 30_000, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      CLI,
      [...args, '--json'],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: cliEnv(), ...(options.signal ? { signal: options.signal } : {}) },
      (error, stdout, stderr) => {
        const parsed = parseJson(stdout)
        if (parsed?.ok === true) {
          resolve(parsed.result ?? {})
          return
        }
        const message =
          parsed?.error?.message ||
          (stderr || '').trim() ||
          (error?.code === 'ENOENT' ? `orca CLI not found at ${CLI}` : error?.message)
        const code = typeof parsed?.error?.code === 'string' ? parsed.error.code : undefined
        reject(new OrcaCliError(message || `orca ${args[0]} failed`, code))
      }
    )
  })
}

function parseJson(text) {
  const trimmed = (text || '').trim()
  if (!trimmed) {
    return null
  }
  try {
    return JSON.parse(trimmed)
  } catch {
    // Some commands print progress lines before the JSON document.
    const start = trimmed.lastIndexOf('\n{')
    try {
      return start >= 0 ? JSON.parse(trimmed.slice(start + 1)) : null
    } catch {
      return null
    }
  }
}
