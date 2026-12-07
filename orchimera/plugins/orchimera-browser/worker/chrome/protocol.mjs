// Wire contract with the Orchimera Chrome extension (ported from Orchimera's chrome-relay-protocol).
export const PROTOCOL_VERSION = 1
export const NATIVE_HOST_NAME = 'jp.walkers.orchimera.chrome_relay'
/** Fixed by the `key` in chrome-extension/manifest.json. */
export const EXTENSION_ID = 'anembhbibodfogjdihhiibnopjbdohgp'
export const EXPECTED_ORIGIN = `chrome-extension://${EXTENSION_ID}/`

/** Chrome refuses host→extension messages over 1 MB; extension→host may be 64 MiB. */
export const MAX_OUTBOUND_BYTES = 1_000_000
export const MAX_INBOUND_BYTES = 64 * 1024 * 1024
export const PING_INTERVAL_MS = 15_000
export const PING_TIMEOUT_MS = 45_000
export const CDP_TIMEOUT_MS = 30_000
export const REJOIN_WINDOW_MS = 120_000

// What this worker understands; screencast and tabs.lend need Orca's own window, so not offered.
export const CAPABILITIES = ['cdp.sessionId', 'tabGroups', 'tabGroups.named', 'tab.mirror']

export class BrowserError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** `chrome:<profileKey>:<tabId>`, the same ids Orchimera handed agents. */
export function pageIdOf(profileKey, tabId) {
  return `chrome:${profileKey}:${tabId}`
}

export function isChromePageId(value) {
  return typeof value === 'string' && value.startsWith('chrome:')
}

export function parsePageId(value) {
  const match = /^chrome:([A-Za-z0-9_-]{1,64}):(\d{1,12})$/.exec(value)
  return match ? { profileKey: match[1], tabId: Number(match[2]) } : null
}

const isTab = (v) => Number.isInteger(v) && v >= 0
const str = (v, max = 4096) => (typeof v === 'string' ? v.slice(0, max) : '')

function tabInfo(m) {
  return isTab(m.tab)
    ? { tab: m.tab, url: str(m.url), title: str(m.title), origin: m.origin === 'agent' ? 'agent' : 'person' }
    : null
}

/** The extension's frame as a checked message, or null for a kind or shape this build skips. */
export function readInbound(frame) {
  if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') {
    return null
  }
  const m = frame
  switch (m.type) {
    case 'hello':
      if (!Number.isInteger(m.protocol) || !/^[A-Za-z0-9_-]{1,64}$/.test(m.profileKey ?? '')) {
        return null
      }
      return {
        type: 'hello',
        protocol: m.protocol,
        extensionVersion: str(m.extensionVersion, 32),
        capabilities: Array.isArray(m.capabilities) ? m.capabilities.filter((c) => typeof c === 'string').slice(0, 32) : [],
        profileKey: m.profileKey,
        profileName: str(m.profileName, 80) || 'Chrome',
        tabs: Array.isArray(m.tabs) ? m.tabs.slice(0, 500).map(tabInfo).filter(Boolean) : []
      }
    case 'cdp.result':
    case 'result':
      return Number.isInteger(m.id) ? m : null
    case 'tab.added': {
      const info = tabInfo(m)
      return info ? { type: 'tab.added', ...info } : null
    }
    case 'tab.updated':
      return isTab(m.tab) ? { type: 'tab.updated', tab: m.tab, url: str(m.url), title: str(m.title) } : null
    case 'cdp.event':
      return isTab(m.tab) && typeof m.method === 'string' ? m : null
    case 'cdp.detached':
    case 'tab.removed':
    case 'person.stop':
    case 'person.resume':
    case 'person.input':
    case 'site.permission':
      return isTab(m.tab) ? m : null
    case 'focus':
      return typeof m.at === 'number' ? m : null
    case 'pong':
      return m
    default:
      return null
  }
}
