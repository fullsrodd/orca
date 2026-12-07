// Where the old Orchimera app ("Claudex Orca") kept its data on this machine, for importing its
// TaskGod connection (dot-taskgod.json) and computer id (dot-link.json). Electron's userData is the
// platform's app-data folder plus the app name, and the old app kept the name "Claudex Orca" on
// every platform (orca src/main/startup/dev-instance-identity.ts:74-75).
// The platform rule is copied from orchimera-browser's cliUserDataPath
// (plugins/orchimera-browser/worker/built-in-control.mjs:31-37): darwin ~/Library/Application
// Support/<name>, win32 %APPDATA%/<name> (none without APPDATA), otherwise $XDG_CONFIG_HOME or
// ~/.config/<name>. Copied, not imported: each plugin is installed on its own and cannot load
// another plugin's files.
// Only ORCHIMERA_LEGACY_USER_DATA overrides it. ORCA_USER_DATA_PATH is the new Orca's profile and is
// never taken for the old app's data.
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'

export const LEGACY_APP_NAME = 'Claudex Orca'
export const LEGACY_OVERRIDE_ENV = 'ORCHIMERA_LEGACY_USER_DATA'

/** The old app's userData folder, or null when it cannot be named here. */
export function legacyUserDataPath(env = process.env, { platform = process.platform, home = process.env.ORCHIMERA_HOME || userInfo().homedir } = {}) {
  const override = env?.[LEGACY_OVERRIDE_ENV]
  if (typeof override === 'string' && override !== '') {
    return resolve(override)
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', LEGACY_APP_NAME)
  if (platform === 'win32') return typeof env?.APPDATA === 'string' && env.APPDATA ? join(env.APPDATA, LEGACY_APP_NAME) : null
  return join(env?.XDG_CONFIG_HOME || join(home, '.config'), LEGACY_APP_NAME)
}
