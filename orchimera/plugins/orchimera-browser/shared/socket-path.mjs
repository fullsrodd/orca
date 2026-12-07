// One private socket per OS user under the real home (from passwd, not $HOME/$TMPDIR, which agents
// may filter or a test may swap); the directory is 0700 so other users cannot plant a listener.
// ORCHIMERA_RUN_DIR moves both sockets for a test, so it never displaces the running plugin's.
import { mkdirSync, chmodSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

export function workerSocketDir() {
  return process.env.ORCHIMERA_RUN_DIR || join(process.env.ORCHIMERA_HOME || userInfo().homedir, '.orchimera', 'run')
}

export function workerSocketPath() {
  return join(workerSocketDir(), 'browser.sock')
}

/** Where the Chrome native host connects; its launcher bakes this path in. */
export function chromeRelaySocketPath() {
  return join(workerSocketDir(), 'chrome-relay.sock')
}

export function ensureWorkerSocketDir() {
  const dir = workerSocketDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  return dir
}
