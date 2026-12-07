// Native messaging registration for the Orchimera extension. The worker only (re)writes the
// launcher under ~/.orchimera; pointing Chrome at it (the NativeMessagingHosts JSON) is the
// cutover's job (chrome/install-native-host.sh), because the running Orchimera still owns it.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromeRelaySocketPath } from '../../shared/socket-path.mjs'
import { EXTENSION_ID, NATIVE_HOST_NAME } from './protocol.mjs'

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const home = () => process.env.ORCHIMERA_HOME || userInfo().homedir

export const paths = {
  nativeHostScript: () => join(PLUGIN_DIR, 'native-host', 'host.mjs'),
  bundledExtension: () => join(PLUGIN_DIR, 'chrome-extension'),
  // A test's ORCHIMERA_RUN_DIR keeps its launcher beside its sockets.
  launcher: () =>
    process.env.ORCHIMERA_RUN_DIR
      ? join(process.env.ORCHIMERA_RUN_DIR, 'orchimera-chrome-host')
      : join(home(), '.orchimera', 'chrome-relay', 'orchimera-chrome-host'),
  extensionCopy: () => join(home(), '.orchimera', 'chrome-extension'),
  chromeHostsDir: () => join(home(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'),
  chromeHostManifest: (dir = paths.chromeHostsDir()) => join(dir, `${NATIVE_HOST_NAME}.json`)
}

const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

function writeIfChanged(path, content, mode) {
  if (existsSync(path) && readFileSync(path, 'utf8') === content) {
    return false
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, mode === undefined ? undefined : { mode })
  if (mode !== undefined) chmodSync(path, mode)
  return true
}

/**
 * The script Chrome runs. `nodeBinary` is Orca's own executable run as Node; a stable path under
 * ~/.orchimera so neither an app update nor a plugin reinstall moves what Chrome remembers.
 */
export function launcherScript({ nodeBinary, hostScript = paths.nativeHostScript(), socketPath = chromeRelaySocketPath() }) {
  return [
    '#!/bin/sh',
    '# Written by the orchimera-browser plugin. Chrome runs this for the Orchimera extension.',
    'unset NODE_OPTIONS',
    `ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(nodeBinary)} ${shellQuote(hostScript)} --socket ${shellQuote(socketPath)} "$@"`,
    ''
  ].join('\n')
}

export function writeLauncher(options) {
  const path = options.launcherPath ?? paths.launcher()
  const changed = writeIfChanged(path, launcherScript(options), 0o755)
  return { path, changed }
}

export function hostManifest(launcherPath = paths.launcher()) {
  return `${JSON.stringify(
    {
      name: NATIVE_HOST_NAME,
      description: 'Orchimera Chrome relay',
      path: launcherPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
    },
    null,
    2
  )}\n`
}

/** Points Chrome at this plugin's launcher. Only the cutover calls this (see the header). */
export function registerNativeHost({ hostsDir = paths.chromeHostsDir(), launcherPath = paths.launcher() } = {}) {
  const path = paths.chromeHostManifest(hostsDir)
  writeIfChanged(path, hostManifest(launcherPath))
  return path
}

/** A stable copy of the extension for "Load unpacked" (same id thanks to the manifest key). */
export function copyExtension(target = paths.extensionCopy()) {
  cpSync(paths.bundledExtension(), target, { recursive: true })
  return target
}

// CLI for chrome/install-native-host.sh: node install.mjs --node <Orca binary> [--hosts-dir <dir>] [--register]
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(name)
    return i === -1 ? undefined : process.argv[i + 1]
  }
  const nodeBinary = arg('--node')
  if (!nodeBinary || !existsSync(nodeBinary)) {
    console.error(`--node must name Orca's executable (got ${nodeBinary ?? 'nothing'})`)
    process.exit(2)
  }
  const launcher = writeLauncher({ nodeBinary })
  console.log(`launcher: ${launcher.path}${launcher.changed ? ' (written)' : ' (unchanged)'}`)
  if (process.argv.includes('--register')) {
    const hostsDir = arg('--hosts-dir')
    console.log(`native host manifest: ${registerNativeHost({ ...(hostsDir ? { hostsDir } : {}), launcherPath: launcher.path })}`)
  }
}
