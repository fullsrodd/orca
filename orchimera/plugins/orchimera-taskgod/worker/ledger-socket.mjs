// Serves the taskgod-ledger MCP servers: they hold no token, so ledger calls go through this worker.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { acquireSocketOwner, SocketOwnerError } from '../shared/socket-owner.mjs'
import { ensureWorkerSocketDir, workerSocketPath } from '../shared/socket-path.mjs'
import { validateCaseBatch } from './case-ledger.mjs'
import { runOrca } from './orca-cli.mjs'
import { isSameWorktree, workspaceNativeId } from './placement.mjs'

const METHODS = new Set(['GET', 'POST', 'PATCH'])

async function nativeIdOf(worktreeId) {
  const { worktrees = [] } = await runOrca(['worktree', 'list'])
  const wt = worktrees.find((w) => isSameWorktree(w, worktreeId))
  if (!wt?.instanceId) {
    throw new Error(`この workspace（${worktreeId}）を Orca で見つけられません`)
  }
  return workspaceNativeId(wt.instanceId)
}

/**
 * The socket both ends use: ORCHIMERA_RUN_DIR moves it for a test (as orchimera-browser's sockets
 * do), so a test never displaces the running plugin's; otherwise the per-user run folder.
 */
export function ledgerSocketPath(env = process.env) {
  return env.ORCHIMERA_RUN_DIR ? join(env.ORCHIMERA_RUN_DIR, 'taskgod.sock') : workerSocketPath()
}

/**
 * The ops. cases: the mail/chat case ledger store (case-ledger.mjs) for `cases_submit`, which
 * checks every message again (never trusting the MCP side's check) and takes only the valid ones.
 */
export function createLedgerHandlers(orca, client, { cases, now = Date.now } = {}) {
  return {
    ping: async () => ({}),
    nativeId: async ({ worktreeId }) => ({ nativeId: await nativeIdOf(worktreeId) }),
    ledger: async ({ method, path, body, actor, text }) => {
      if (!METHODS.has(method) || typeof path !== 'string' || !path.startsWith('/')) {
        throw new Error('bad ledger request')
      }
      // Person-only actions (answers, revokes) never come from an agent's tools.
      const result = await client.request(method, path, { body, actor })
      return { result: text && typeof result !== 'string' ? JSON.stringify(result) : result }
    },
    cases_submit: async ({ messages }) => {
      if (!cases) {
        throw new Error('案件台帳の保存先がありません')
      }
      const checked = validateCaseBatch(messages)
      if (checked.error) {
        throw new Error(checked.error)
      }
      // The worker's own receipt time (the freshness of a collection); anything sent is not used.
      const submittedAt = now()
      const ledger = checked.accepted.length
        ? await cases.ingest(checked.accepted.map((item) => ({ ...item.message, submittedAt })))
        : await cases.read()
      // A Bot's addressedToUser is stored only as an unverified claim (addressedToUserClaim).
      const claims = checked.accepted.filter((item) => typeof item.message.addressedToUserClaim === 'boolean').length
      // Accepted is not taken: Mention digest rooms and resends add nothing, and say so.
      const outcome = ledger.outcome ?? []
      const count = (kind) => outcome.filter((value) => value === kind).length
      const notTaken = checked.accepted.flatMap((item, i) =>
        outcome[i] === 'duplicate'
          ? [{ index: item.index, reason: '既に入っています（再送）' }]
          : outcome[i] === 'mentionDigest'
            ? [{ index: item.index, reason: 'Mention digest の部屋は案件にしません' }]
            : []
      )
      return {
        accepted: checked.accepted.length,
        added: count('added'),
        updated: count('updated'),
        notTaken,
        rejected: checked.rejected,
        cases: ledger.cases.length,
        addressedToUserClaims: { count: claims, status: 'unverified' }
      }
    }
  }
}

/** One connection: newline-delimited JSON requests, one reply line each (unchanged protocol). */
function ledgerConnection(handlers) {
  return (socket) => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', async (chunk) => {
      buffer += chunk
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let reply
        try {
          const request = JSON.parse(line)
          const handler = handlers[request.op]
          reply = handler ? { ok: true, ...(await handler(request)) } : { ok: false, error: `unknown op ${request.op}` }
        } catch (error) {
          reply = { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        socket.write(`${JSON.stringify(reply)}\n`)
      }
    })
    socket.on('error', () => {})
  }
}

/**
 * Claims the worker socket exclusively (shared/socket-owner.mjs) and serves the ops on it.
 * Resolves to stop() (async; removes the socket only while it is still ours). Rejects with a
 * SocketOwnerError when it cannot own it: 'already_owned' when a live worker serves it (that
 * worker is left alone), or the owner's own code (unverifiable, busy, not-socket, foreign-owner,
 * unsupported on Windows, listen-failed). A dead socket left behind is cleared and taken.
 * options.platform: for tests only.
 */
export async function serveLedger(orca, client, options = {}) {
  const handlers = createLedgerHandlers(orca, client, options)
  const socketPath = ledgerSocketPath(options.env)
  if (socketPath === workerSocketPath()) {
    ensureWorkerSocketDir()
  } else {
    mkdirSync(join(socketPath, '..'), { recursive: true, mode: 0o700 })
  }
  let owner
  try {
    owner = await acquireSocketOwner({
      path: socketPath,
      onConnection: ledgerConnection(handlers),
      ...(options.platform ? { platform: options.platform } : {})
    })
  } catch (error) {
    if (error?.code === 'in-use') {
      throw new SocketOwnerError('already_owned', `another taskgod worker is serving ${socketPath}; not taking it over`, socketPath)
    }
    throw error
  }
  return () => owner.release()
}
