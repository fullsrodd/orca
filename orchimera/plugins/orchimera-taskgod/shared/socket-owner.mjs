// COPIED from plugins/orchimera-browser/shared/socket-owner.mjs
// (SHA-256 50ece32d048f301081a84f99c07fbff4511f8655678cdb8b8e935a5e6d6894f5, CYCLE-035).
// Each plugin is installed on its own, so taskgod cannot import browser's file; the code below is
// that file unchanged (only this header is added). Keep the two in step when either changes.
// Exclusive ownership of a Unix socket endpoint, so a second worker never displaces a live one.
// Node closes a bound pipe by unlinking its path, which would delete a successor's endpoint; so the
// server binds a private sibling name and is hard-linked to the public name (link() is atomic and
// fails with EEXIST), and only a path that still points at our inode is ever removed.
// Stale-socket removal and our own release run under a mkdir lock beside the endpoint.
// Supported: macOS and Linux. Windows named pipes are not handled and are refused.
import { createConnection, createServer } from 'node:net'
import { chmodSync, linkSync, lstatSync, mkdirSync, renameSync, rmSync, rmdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

const PROBE_TIMEOUT_MS = 1_000
const LOCK_WAIT_MS = 3_000
const LOCK_STALE_MS = 15_000

export class SocketOwnerError extends Error {
  constructor(code, message, path) {
    super(message)
    this.name = 'SocketOwnerError'
    this.code = code
    this.path = path
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lstatOrNull = (path) => {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}
const sameInode = (a, b) => a !== null && b !== null && a.ino === b.ino && a.dev === b.dev

/** 'live' (accepts), 'dead' (refused twice), 'gone', or 'unknown' (timeout/permission/other: never read as dead). */
export function probeSocket(path, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const once = () =>
    new Promise((resolve) => {
      const probe = createConnection(path)
      const settle = (result) => {
        clearTimeout(timer)
        probe.removeAllListeners()
        probe.on('error', () => {})
        probe.destroy()
        resolve(result)
      }
      const timer = setTimeout(() => settle('unknown'), timeoutMs)
      probe.once('connect', () => settle('live'))
      probe.once('error', (error) => settle(error?.code === 'ECONNREFUSED' ? 'dead' : error?.code === 'ENOENT' ? 'gone' : 'unknown'))
    })
  return once().then(async (first) => {
    if (first !== 'dead') return first
    // A listener with a full backlog can also refuse; ask again before calling it dead.
    await sleep(50)
    return once()
  })
}

async function takeLock(lockPath, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      mkdirSync(lockPath, { mode: 0o700 })
      return lstatSync(lockPath)
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
    const held = lstatOrNull(lockPath)
    if (held && Date.now() - held.mtimeMs > staleMs) {
      // Move the apparent stale lock aside, and put it back if it turns out to be a fresh one.
      const aside = `${lockPath}.stale.${randomBytes(4).toString('hex')}`
      try {
        renameSync(lockPath, aside)
        if (sameInode(lstatOrNull(aside), held)) rmdirSync(aside)
        else {
          try {
            renameSync(aside, lockPath)
          } catch {}
        }
      } catch {}
      continue
    }
    if (Date.now() >= deadline) {
      throw new SocketOwnerError('busy', `another worker is claiming ${lockPath.replace(/\.lock$/, '')}; not taking it over`, lockPath)
    }
    await sleep(25)
  }
}

function dropLock(lockPath, token) {
  try {
    if (sameInode(lstatOrNull(lockPath), token)) rmdirSync(lockPath)
  } catch {}
}

/** Refuses anything that is not a socket of ours; removes it only when nothing answers on it. */
async function clearStaleEndpoint(path) {
  const found = lstatOrNull(path)
  if (found === null) return
  if (!found.isSocket()) {
    throw new SocketOwnerError('not-socket', `${path} exists and is not a socket (or is a symlink); left untouched`, path)
  }
  if (typeof process.getuid === 'function' && found.uid !== process.getuid()) {
    throw new SocketOwnerError('foreign-owner', `${path} belongs to another user; left untouched`, path)
  }
  const state = await probeSocket(path)
  if (state === 'live') throw new SocketOwnerError('in-use', `${path} is served by a running process`, path)
  if (state === 'unknown') {
    throw new SocketOwnerError('unverifiable', `${path} did not answer clearly; not treating it as dead`, path)
  }
  if (state === 'dead' && sameInode(lstatOrNull(path), found)) rmSync(path, { force: true })
}

/**
 * Claims `path` or rejects with SocketOwnerError (in-use, unverifiable, not-socket, foreign-owner,
 * busy, unsupported, listen-failed). Resolves to { path, server, release() }.
 */
export async function acquireSocketOwner({ path, onConnection, platform = process.platform }) {
  if (platform === 'win32') throw new SocketOwnerError('unsupported', 'socket ownership is not implemented for Windows', path)
  const lockPath = `${path}.lock`
  const lock = await takeLock(lockPath)
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    onConnection(socket)
  })
  const privatePath = `${path}.${process.pid}.${randomBytes(4).toString('hex')}`
  const closeServer = () =>
    new Promise((resolve) => {
      for (const socket of sockets) socket.destroy()
      if (!server.listening) return resolve()
      server.close(() => resolve())
    })
  let ours = null
  try {
    await clearStaleEndpoint(path)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(privatePath, () => {
        server.off('error', reject)
        resolve()
      })
    }).catch((error) => {
      throw new SocketOwnerError('listen-failed', `cannot listen for ${path}: ${error.message}`, path)
    })
    chmodSync(privatePath, 0o600)
    try {
      linkSync(privatePath, path)
    } catch (error) {
      if (error?.code === 'EEXIST') throw new SocketOwnerError('in-use', `${path} appeared while claiming it; left untouched`, path)
      throw new SocketOwnerError('listen-failed', `cannot publish ${path}: ${error.message}`, path)
    }
    ours = lstatOrNull(path)
    rmSync(privatePath, { force: true })
  } catch (error) {
    await closeServer()
    rmSync(privatePath, { force: true })
    dropLock(lockPath, lock)
    throw error
  }
  dropLock(lockPath, lock)

  let released = null
  return {
    path,
    server,
    release() {
      released ??= (async () => {
        await closeServer()
        // Remove the endpoint only while it is still ours, and exclude a claimant mid-takeover.
        let held = null
        try {
          held = await takeLock(lockPath)
        } catch {}
        try {
          if (held !== null && sameInode(lstatOrNull(path), ours)) rmSync(path, { force: true })
        } finally {
          if (held !== null) dropLock(lockPath, held)
        }
      })()
      return released
    }
  }
}

/** Claims several endpoints in order; on any failure releases what was already claimed and rethrows. */
export async function acquireSocketOwners(specs) {
  const owners = []
  const releaseAll = () => Promise.all(owners.splice(0).reverse().map((owner) => owner.release().catch(() => {})))
  try {
    for (const spec of specs) owners.push(await acquireSocketOwner(spec))
  } catch (error) {
    await releaseAll()
    throw error
  }
  return { owners, release: releaseAll }
}
