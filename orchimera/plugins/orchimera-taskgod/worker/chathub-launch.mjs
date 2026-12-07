// The known chathub MCP definition, and nothing else: mcpServers.chathub (command, args, env) from
// the top level of the owner's ~/.claude.json, as the old dot read it (dot-chathub-mcp-read.ts
// existingChathubMcpEntry). Every other field and every other MCP definition is dropped unread
// into anything this returns. command, args and env may hold secrets: they are never put in an
// error, a log, a return value meant for display, or storage. The resolved launch hides them from
// JSON.stringify and util.inspect; only chathub-evidence.mjs passes them to spawn.
// Only a stdio definition (command) is accepted; a url definition or none is "not configured".
// The config path is injectable (tests use temp files; they never read the real ~/.claude.json).
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MAX_CONFIG_BYTES = 2 * 1024 * 1024
// The home directory as the old dot took it (os.homedir(), which follows HOME): tests run the worker
// with a temporary HOME holding a fixture. There is no other way to point it elsewhere.
export const defaultClaudeConfigPath = () => join(homedir(), '.claude.json')

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const unavailable = (reason) => ({ ok: false, reason })

/** A launch whose command, args and env never show when printed, logged or serialized. */
function sealedLaunch(command, args, env) {
  const launch = {}
  const hidden = { enumerable: false, writable: false, configurable: false }
  Object.defineProperty(launch, 'command', { ...hidden, value: command })
  Object.defineProperty(launch, 'args', { ...hidden, value: Object.freeze([...args]) })
  Object.defineProperty(launch, 'env', { ...hidden, value: Object.freeze({ ...env }) })
  const shown = () => ({ chathub: 'stdio', args: args.length, envKeys: Object.keys(env).length })
  Object.defineProperty(launch, 'toJSON', { ...hidden, value: shown })
  Object.defineProperty(launch, Symbol.for('nodejs.util.inspect.custom'), { ...hidden, value: shown })
  return Object.freeze(launch)
}

/**
 * { ok: true, launch } or { ok: false, reason } with reason one of config_unavailable,
 * config_too_large, config_invalid, chathub_not_configured, chathub_disabled, chathub_not_stdio,
 * chathub_definition_invalid. Reasons never quote the file or the definition.
 */
export function resolveChathubLaunch({ configPath = defaultClaudeConfigPath() } = {}) {
  let raw
  try {
    if (statSync(configPath).size > MAX_CONFIG_BYTES) return unavailable('config_too_large')
    raw = readFileSync(configPath, 'utf8')
  } catch {
    return unavailable('config_unavailable')
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch {
    // JSON.parse's message can quote the file: never pass it on.
    return unavailable('config_invalid')
  }
  const entry = isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers.chathub : undefined
  config = null
  raw = null
  if (!isRecord(entry)) return unavailable('chathub_not_configured')
  if (entry.enabled === false || entry.disabled === true) return unavailable('chathub_disabled')
  if (entry.url !== undefined || entry.httpUrl !== undefined || (entry.type !== undefined && entry.type !== 'stdio')) {
    return unavailable('chathub_not_stdio')
  }
  const { command, args = [], env = {} } = entry
  if (typeof command !== 'string' || !command.trim()) return unavailable('chathub_not_stdio')
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return unavailable('chathub_definition_invalid')
  if (!isRecord(env) || !Object.values(env).every((value) => typeof value === 'string')) return unavailable('chathub_definition_invalid')
  return { ok: true, launch: sealedLaunch(command, args, env) }
}
