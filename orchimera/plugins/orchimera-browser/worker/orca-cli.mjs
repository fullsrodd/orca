// The `orca` CLI of the Orca that runs this worker; used where the host API has no equivalent
// (instanceId, model/effort on launch, terminal liveness).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

function cliPath() {
  if (process.env.ORCHIMERA_ORCA_CLI) {
    return process.env.ORCHIMERA_ORCA_CLI
  }
  // The worker runs on Orca's own binary (Contents/MacOS/Orca); the CLI ships beside it.
  const bundled = join(dirname(process.execPath), '..', 'Resources', 'bin', 'orca')
  if (existsSync(bundled)) {
    return bundled
  }
  // An unpackaged Orca writes its CLI wrapper into its own profile; PATH may name another Orca.
  const profileCli = process.env.ORCA_USER_DATA_PATH ? join(process.env.ORCA_USER_DATA_PATH, 'cli', 'bin', 'orca') : null
  return profileCli && existsSync(profileCli) ? profileCli : 'orca'
}

export class OrcaCliError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}

export function runOrca(args, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    execFile(
      // A test points only the Mac-app relay at a fake `orca computer`, so it never reads the person's apps.
      args[0] === 'computer' && process.env.ORCHIMERA_COMPUTER_CLI ? process.env.ORCHIMERA_COMPUTER_CLI : cliPath(),
      [...args, '--json'],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        let parsed = null
        try {
          parsed = JSON.parse((stdout || '').trim())
        } catch {
          parsed = null
        }
        if (parsed?.ok === true) {
          resolve(parsed.result ?? {})
          return
        }
        const message =
          parsed?.error?.message || (stderr || '').trim() || error?.message || `orca ${args[0]} failed`
        reject(new OrcaCliError(message, parsed?.error?.code))
      }
    )
  })
}
