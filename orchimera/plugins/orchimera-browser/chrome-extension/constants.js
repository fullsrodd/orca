// Shared by the service worker modules. Names follow decisions.md 1.
export const NATIVE_HOST = 'jp.walkers.orchimera.chrome_relay'
export const PROTOCOL = 1
export const CAPABILITIES = [
  'cdp.sessionId',
  'tabGroups',
  'screencast',
  'tabs.lend',
  'tabGroups.named',
  'tab.mirror'
]
export const GROUP_NAME = 'Orchimera'
// Same leading marks as Claude in Chrome (claude-in-chrome-ux.md 2-2).
export const PREFIX = { working: '⌛', waiting: '🔔', done: '✅' }
export const PREFIX_PATTERN = /^(⌛|🔔|✅)/
// Same idle gap Claude in Chrome uses before detaching (claude-in-chrome-ux.md 6).
export const DEBUGGER_IDLE_MS = 20_000
export const KEEPALIVE_MS = 20_000
export const RECONNECT_DELAYS_MS = [2_000, 5_000, 15_000, 60_000]

// Adapted from microsoft/playwright packages/extension/src/ownedTab.ts (Apache-2.0,
// Copyright (c) Microsoft Corporation): Chrome refuses to debug these pages. Web Store added.
const NON_DEBUGGABLE = [
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'https://chromewebstore.google.com/',
  'https://chrome.google.com/webstore'
]

export function isDebuggableUrl(url) {
  return typeof url === 'string' && !NON_DEBUGGABLE.some((prefix) => url.startsWith(prefix))
}

// One group per workspace, titled with a short form of its name; plain "Orchimera" for a tab the
// person handed over. Why short: "Orchimera · <name>" chips crowded the tab strip off the screen.
// A trailing word joiner (invisible) marks the group as ours.
const MARK = '\u2060'
const LEGACY_NAMED = `${GROUP_NAME} · `
const TITLE_WIDTH = 12
const GROUP_COLORS = ['orange', 'blue', 'green', 'purple', 'cyan', 'pink', 'yellow', 'red', 'grey']

function shortName(name) {
  let width = 0
  let out = ''
  for (const char of name) {
    width += char.codePointAt(0) > 0xff ? 2 : 1
    if (width > TITLE_WIDTH) {
      break
    }
    out += char
  }
  return out.trim()
}

export function orchimeraGroupTitle(label) {
  const name = typeof label === 'string' ? shortName(label.trim()) : ''
  return name ? name + MARK : GROUP_NAME
}

/** The short title for a group made by an older extension as "Orchimera · <name>", else null. */
export function shortenedLegacyTitle(title) {
  const mark = title.match(PREFIX_PATTERN)?.[0] ?? ''
  const bare = title.slice(mark.length)
  return bare.startsWith(LEGACY_NAMED)
    ? mark + orchimeraGroupTitle(bare.slice(LEGACY_NAMED.length))
    : null
}

export function orchimeraGroupColor(title) {
  if (title === GROUP_NAME) {
    return 'orange'
  }
  let hash = 0
  for (const char of title) {
    hash = (hash * 31 + char.codePointAt(0)) >>> 0
  }
  return GROUP_COLORS[1 + (hash % (GROUP_COLORS.length - 1))]
}

export function isOrchimeraGroupTitle(title) {
  if (typeof title !== 'string') {
    return false
  }
  const bare = title.replace(PREFIX_PATTERN, '')
  return bare === GROUP_NAME || bare.endsWith(MARK) || bare.startsWith(LEGACY_NAMED)
}
