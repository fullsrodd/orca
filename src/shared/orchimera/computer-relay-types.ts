// Computer-use phone relay: a person takes over the Mac app an agent was driving.
// See docs/design/computer-use-relay/design.md.

export const COMPUTER_RELAY_RUNTIME_CAPABILITY = 'computer.window-relay.v1' as const

export const COMPUTER_HANDOFF_KINDS = [
  'login',
  'two-factor',
  'permission',
  'confirm',
  'other'
] as const
export type ComputerHandoffKind = (typeof COMPUTER_HANDOFF_KINDS)[number]

export type ComputerHandoffOutcome = 'resumed' | 'closed' | 'still_waiting'

export type ComputerHandoffResult = {
  outcome: ComputerHandoffOutcome
  app: string
  reason: string
}

export type ComputerRelayMacDisplay = 'awake' | 'locked' | 'unlocking' | 'unlocked-covered'

export type ComputerRelayControlState = {
  targetId: string
  appName?: string
  phase: 'available' | 'pausing' | 'paused'
  revision: number
  handoff?: { reason: string; requestedAt: number; kind?: ComputerHandoffKind }
  agentRecentlyActive?: boolean
  macDisplay?: ComputerRelayMacDisplay
  humanAtMac?: boolean | 'unknown'
  systemDialog?: string
}

/** `app:<bundleId>` when the app has one, else `pid:<n>`; stable across windows of one app. */
export function computerRelayTargetId(app: { bundleId: string | null; pid: number }): string {
  return app.bundleId ? `app:${app.bundleId}` : `pid:${app.pid}`
}

export function computerHandoffAttentionId(targetId: string, requestedAt: number): string {
  return `computer-handoff:${encodeURIComponent(targetId)}:${requestedAt}`
}

/** One row of the element list the phone shows while the Mac is locked (design.md §10). */
export type ComputerRelayElementKind = 'heading' | 'text' | 'button' | 'field' | 'toggle' | 'menu'

export type ComputerRelayElement = {
  /** Valid only with the list's `token`. */
  ref: string
  kind: ComputerRelayElementKind
  label: string
  /** Never sent for a password field. */
  value?: string
  secure?: boolean
  checked?: boolean
  enabled: boolean
  depth: number
}

/** `computer.windowcast` while locked, for a phone that asked for `lockedElements`. */
export type ComputerRelayElementsCast = {
  kind: 'elements'
  epoch?: number
  token: string
  windowTitle?: string
  elements: ComputerRelayElement[]
  /** False when the app exposes nothing the phone can press or fill. */
  operable: boolean
  /** Whether the host keeps trying to capture video and may switch to frames. */
  capture: 'trying' | 'unavailable'
}
