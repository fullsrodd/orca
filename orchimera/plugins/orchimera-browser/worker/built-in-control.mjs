// The person's stop for AI actions in Orca's built-in browser (all workspaces, all agents at once).
// One file holds the state, in the host's data folder for this plugin inside the running profile:
// `<userData>/plugins-data/<publisher>.<id>/built-in-control.json` (Orca v1.4.287: plugins-data,
// plugin key `${publisher}.${id}`, publisher `local` when the manifest names none). An isolated
// instance keeps its own. Only the worker writes it, through the plugin's two commands; every MCP
// server reads it before it sends anything to the built-in browser through the `orca` CLI, from
// the profile that CLI would reach. A file that cannot be read or makes no sense, or a profile that
// cannot be named, means "stopped"; no file means "never stopped". Handoff never touches it, and
// the Chrome route has its own per-page pause. Commands that bypass the MCP server (the CLI or RPC
// used directly) are not covered.
//
// Boundary: a command handler gets only (args, { signal }) from the host, the same for the
// command palette and for the `plugins.invokeCommand` RPC, so these commands cannot tell the
// person from an agent that calls that RPC. Nothing here claims "only the person can resume".
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { BrowserError } from './chrome/protocol.mjs'

export const CONTROL_FILE = 'built-in-control.json'
export const PAUSE_COMMAND = 'browser.builtIn.pause'
export const RESUME_COMMAND = 'browser.builtIn.resume'

/**
 * The profile the `orca` CLI reaches with `env` (Orca v1.4.287 getDefaultUserDataPath, the packaged
 * app's rule): ORCA_USER_DATA_PATH, else the platform's default `orca` folder. null when it cannot
 * be named (Windows without APPDATA).
 */
export function cliUserDataPath(env = process.env, { platform = process.platform, home = homedir() } = {}) {
  if (typeof env?.ORCA_USER_DATA_PATH === 'string' && env.ORCA_USER_DATA_PATH !== '') {
    return resolve(env.ORCA_USER_DATA_PATH)
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'orca')
  if (platform === 'win32') return typeof env?.APPDATA === 'string' && env.APPDATA ? join(env.APPDATA, 'orca') : null
  return join(env?.XDG_CONFIG_HOME || join(home, '.config'), 'orca')
}

/** The host's key for this plugin, `${publisher}.${id}`, from the manifest next to this folder. */
export function pluginKey(readManifest = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')) {
  for (const name of ['orca-plugin.json', 'orca-plugin.template.json']) {
    try {
      const manifest = JSON.parse(readManifest(name))
      if (typeof manifest?.id === 'string' && /^[A-Za-z0-9_-]+$/.test(manifest.id)) {
        const publisher = typeof manifest.publisher === 'string' && manifest.publisher ? manifest.publisher : 'local'
        return /^[A-Za-z0-9_-]+$/.test(publisher) ? `${publisher}.${manifest.id}` : null
      }
    } catch {
      // try the next manifest
    }
  }
  return null
}

/** The state file of the profile `env` names (see cliUserDataPath), or null when it cannot be named. */
export function builtInControlPath(env = process.env, options = {}) {
  const userData = cliUserDataPath(env, options)
  const key = options.key !== undefined ? options.key : pluginKey()
  return userData && key ? join(userData, 'plugins-data', key, CONTROL_FILE) : null
}

/** { state: 'never' } | { state: 'running' } | { state: 'paused', since } | { state: 'unreadable', reason } | { state: 'unresolved' } */
export function parseBuiltInControl(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { state: 'unreadable', reason: `parse failed: ${error.message}` }
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || typeof parsed.paused !== 'boolean') {
    return { state: 'unreadable', reason: 'not a version 1 state with a boolean "paused"' }
  }
  return parsed.paused ? { state: 'paused', since: typeof parsed.since === 'string' ? parsed.since : null } : { state: 'running' }
}

const fromReadError = (error) =>
  error?.code === 'ENOENT' ? { state: 'never' } : { state: 'unreadable', reason: `read failed: ${error?.code ?? error?.message}` }

export function readBuiltInControl(path, read = readFileSync) {
  if (path === null) return { state: 'never' }
  try {
    return parseBuiltInControl(read(path, 'utf8'))
  } catch (error) {
    return fromReadError(error)
  }
}

export async function readBuiltInControlAsync(path, read = readFile) {
  if (path === null) return { state: 'never' }
  try {
    return parseBuiltInControl(await read(path, 'utf8'))
  } catch (error) {
    return fromReadError(error)
  }
}

export const isStopped = (control) => control.state === 'paused' || control.state === 'unreadable' || control.state === 'unresolved'

/** Whole-file replace (write then rename), so a reader never sees half a state. */
export function writeBuiltInControl(path, paused, now = () => new Date()) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  const body = { version: 1, paused, [paused ? 'since' : 'resumedAt']: now().toISOString() }
  try {
    writeFileSync(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600 })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** What the agent gets instead of a built-in browser action while stopped. */
export function pausedError(control) {
  const why =
    control.state === 'unresolved'
      ? '内蔵ブラウザのAI操作の停止状態をどこで確かめるか決められないため、止まっている扱いにしています。'
      : control.state === 'unreadable'
        ? '内蔵ブラウザのAI操作の停止状態を読めないため、止まっている扱いにしています。'
        : '本人が内蔵ブラウザのAI操作を止めています。'
  return new BrowserError(
    'browser_automation_paused',
    `${why}再開されるまで待ってください。別のブラウザや CLI に切り替えて回避しないでください。本人に頼みたいことがあれば handoff を使えます。`
  )
}

/**
 * Registers the two commands. path: the state file (null: the profile is unknown, so nothing can
 * be stopped or resumed and the commands say so). onChange: called after each write (status bar).
 */
export function registerBuiltInControl(orca, { path, onChange = async () => {}, write = writeBuiltInControl } = {}) {
  const set = async (paused) => {
    if (path === null) {
      throw new Error('この Orca のプロファイルの場所が分からないため、内蔵ブラウザの停止状態を保存できませんでした。')
    }
    write(path, paused)
    await onChange()
  }
  orca.commands.register(PAUSE_COMMAND, async () => {
    await set(true)
    return '内蔵ブラウザのAI操作を止めました。このプラグインの道具を通る内蔵ブラウザの操作は、再開するまで送られません。既に送り出した操作、道具を通らない CLI・RPC の直接操作、Chrome の操作は対象外です。'
  })
  orca.commands.register(RESUME_COMMAND, async () => {
    await set(false)
    return '内蔵ブラウザのAI操作を再開しました。'
  })
}
