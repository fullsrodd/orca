// Writes each plugin's orca-plugin.json from its template for one Orca install, because
// contributes.mcpServers[].command must be an absolute path.
// Usage (macOS): ELECTRON_RUN_AS_NODE=1 <Orca.app>/Contents/MacOS/Orca scripts/render-manifests.mjs [/path/to/Orca.app]
// Usage (Linux, Windows): node scripts/render-manifests.mjs --executable <absolute path to Orca>
//          [--cli <absolute path to the orca CLI>]
// Outside macOS the .app layout is not guessed: without --executable nothing is written.
// --plugins-dir <dir> renders another folder of plugins (tests); the default is this repo's plugins/.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAC_EXECUTABLE = '${ORCA_APP}/Contents/MacOS/Orca'
const MAC_CLI = '${ORCA_APP}/Contents/Resources/bin/orca'

/**
 * The manifest text for one plugin: ${PLUGIN_DIR} becomes pluginDir, the Orca executable and CLI
 * become their paths, any other ${ORCA_APP} becomes app. A placeholder left without a value is an
 * error (nothing half-filled is written). Returns { text } or { error }.
 */
export function renderManifest(template, { executable, cli, app, pluginDir }) {
  // The placeholders sit inside JSON strings: each value goes in JSON-escaped (Windows backslashes).
  const inJson = (value) => JSON.stringify(String(value)).slice(1, -1)
  let text = template.replaceAll('${PLUGIN_DIR}', inJson(pluginDir))
  text = text.replaceAll(MAC_EXECUTABLE, inJson(executable))
  if (cli) text = text.replaceAll(MAC_CLI, inJson(cli))
  if (text.includes(MAC_CLI)) {
    return { error: 'このテンプレートは Orca の CLI のパスが要ります（--cli <絶対パス>）' }
  }
  if (app) text = text.replaceAll('${ORCA_APP}', inJson(app))
  if (text.includes('${ORCA_APP}')) {
    return { error: 'このテンプレートは Orca.app の場所が要ります（macOS で .app を渡してください）' }
  }
  try {
    JSON.parse(text)
  } catch (error) {
    return { error: `テンプレートが JSON になりません: ${error.message}` }
  }
  return { text: text.endsWith('\n') ? text : `${text}\n` }
}

const valueOf = (argv, name) => {
  const index = argv.indexOf(name)
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : undefined
}

/**
 * What to fill in, from the command line: { executable, cli, app } or { error }.
 * macOS: the .app (positional, default /Applications/Orca.app) gives all three, unless
 * --executable is given. Elsewhere: --executable (absolute) is required; --cli is optional.
 */
export function resolveTargets({ platform = process.platform, argv = [] } = {}) {
  const executable = valueOf(argv, '--executable')
  const cli = valueOf(argv, '--cli')
  const isAbsolute = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  for (const [name, value] of [['--executable', executable], ['--cli', cli]]) {
    if (value !== undefined && !isAbsolute(value)) return { error: `${name} は絶対パスで指定してください` }
  }
  if (executable) {
    return { executable, ...(cli ? { cli } : {}) }
  }
  if (platform !== 'darwin') {
    return { error: `macOS 以外（${platform}）では Orca の場所を推測しません。--executable <絶対パス> を指定してください` }
  }
  const flagValues = new Set(['--cli', '--plugins-dir'].map((flag) => valueOf(argv, flag)).filter(Boolean))
  const positional = argv.find((value) => !value.startsWith('--') && !flagValues.has(value))
  const app = resolve(positional ?? '/Applications/Orca.app')
  return { app, executable: join(app, 'Contents', 'MacOS', 'Orca'), cli: cli ?? join(app, 'Contents', 'Resources', 'bin', 'orca') }
}

/** Renders every plugin under pluginsDir; checks the executable exists first. Exit code. */
export function main({ argv = process.argv.slice(2), platform = process.platform, log = console.log, error = console.error } = {}) {
  const targets = resolveTargets({ platform, argv })
  if (targets.error) {
    error(targets.error)
    return 1
  }
  if (!existsSync(targets.executable)) {
    error(`Orca の実行ファイルが見つかりません: ${targets.executable}`)
    return 1
  }
  const pluginsDir = resolve(valueOf(argv, '--plugins-dir') ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins'))
  // Every manifest is rendered before any is written, so a failure writes nothing.
  const rendered = []
  for (const name of readdirSync(pluginsDir)) {
    const dir = join(pluginsDir, name)
    const template = join(dir, 'orca-plugin.template.json')
    if (!existsSync(template)) continue
    const result = renderManifest(readFileSync(template, 'utf8'), { ...targets, pluginDir: dir })
    if (result.error) {
      error(`${name}: ${result.error}`)
      return 1
    }
    rendered.push({ name, file: join(dir, 'orca-plugin.json'), text: result.text })
  }
  for (const { name, file, text } of rendered) {
    writeFileSync(file, text)
    log(`${name}: wrote orca-plugin.json for ${targets.app ?? targets.executable}`)
  }
  return 0
}

/** Run as a script (also through a symlink, e.g. /tmp → /private/tmp), not when imported. */
const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = main()
}
