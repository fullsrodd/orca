// Mac-app relay (ported from Orchimera's computer-relay): the person sees and operates a Mac app from
// the phone, takes it from the AI (pause) and gives it back; the AI hands an app over for a login,
// code, permission or final confirmation. Screens and input go through Orca's own `orca computer`
// (background input, never raising the window). While the Mac is locked the app is offered as its
// accessibility elements instead of a picture. Answers the phone only after the person turned the
// relay on at the Mac (`computer.relay.on`), and refuses an agent's `orca computer` on an app the
// person holds, or while the person is using the Mac.
import { execFile } from 'node:child_process'

const HANDOFF_WAIT_MS = 10 * 60_000
const PERSON_ACTIVE_MS = 3_000
const KINDS = new Set(['login', 'two-factor', 'permission', 'confirm', 'other'])

export const targetIdOf = (app) => `app:${String(app).trim().toLowerCase()}`

const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')

/** One accessibility tree line (`\t…<index> <role> <title>`) as the phone's element row. */
export function parseTreeLine(line) {
  const match = /^(\t*)(\d+) (.*)$/.exec(line)
  if (!match) return null
  const body = match[3]
  const disabled = body.includes(' (disabled)')
  const clean = body.replace(' (disabled)', '')
  const space = clean.indexOf(' ')
  const kind = space === -1 ? clean : clean.slice(0, space)
  const label = space === -1 ? '' : clean.slice(space + 1)
  return {
    ref: match[2],
    kind,
    label: label.slice(0, 200),
    secure: /secure/i.test(kind),
    enabled: !disabled,
    depth: match[1].length
  }
}

export function parseTree(treeText) {
  return String(treeText ?? '')
    .split('\n')
    .map(parseTreeLine)
    .filter(Boolean)
    .slice(0, 400)
}

function sh(file, args, timeoutMs = 5_000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs }, (error, stdout) => resolve(error ? '' : String(stdout)))
  })
}

/** macOS: the console session's lock and the time since the last keyboard or mouse input. */
export const macProbes = {
  async locked() {
    return /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(await sh('/usr/sbin/ioreg', ['-n', 'Root', '-d1']))
  },
  async idleMs() {
    const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(await sh('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d4']))
    return match ? Number(match[1]) / 1e6 : Number.POSITIVE_INFINITY
  }
}

/**
 * deps: runOrca(args) → result (the `orca computer` JSON), probes ({ locked, idleMs }),
 * enabled() → the person's relay switch, awake(on) (keeps the Mac awake while an app is handed over),
 * notify(title, body), now().
 */
export class MacRelay {
  constructor(deps) {
    this.deps = deps
    this.targets = new Map()
    this.epoch = 0
  }

  now() {
    return this.deps.now?.() ?? Date.now()
  }

  target(targetId) {
    const target = this.targets.get(targetId)
    if (!target) throw new Error('この Mac のアプリはまだ中継されていません')
    return target
  }

  state(targetId) {
    const target = this.target(targetId)
    return {
      targetId,
      phase: target.phase,
      appName: target.appName,
      ...(target.handoff ? { handoff: { reason: target.handoff.reason, requestedAt: target.handoff.requestedAt } } : {}),
      ...(target.lastAgentAt && this.now() - target.lastAgentAt < 20_000 ? { agentRecentlyActive: true } : {})
    }
  }

  requireEnabled() {
    if (!this.deps.enabled()) {
      throw new Error('Mac のアプリ中継は切れています。Mac の Orca でコマンド「Mac アプリ中継: スマホからの操作を許可」を実行してください')
    }
  }

  remember(app) {
    const targetId = targetIdOf(app)
    if (!this.targets.has(targetId)) {
      this.targets.set(targetId, { app: String(app), appName: String(app), phase: 'available', handoff: null, waiters: [] })
    }
    return targetId
  }

  /** The AI hands an app to the person; resolves when they hand it back, or still_waiting after 10 minutes. */
  async handoff({ app, reason, kind, worktreeId }) {
    const targetId = this.remember(app)
    const target = this.targets.get(targetId)
    if (!target.handoff) {
      target.handoff = {
        reason: text(reason) || '確認してください',
        kind: KINDS.has(kind) ? kind : 'other',
        worktreeId: typeof worktreeId === 'string' ? worktreeId : undefined,
        requestedAt: this.now()
      }
      target.phase = 'paused'
      this.deps.awake?.(true)
      await this.deps.notify?.(`${target.appName}: ${target.handoff.reason}`, 'スマホか Mac で操作して、終わったら AI に戻してください')
    }
    if (target.phase !== 'paused') return { outcome: 'resumed', targetId }
    const outcome = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('still_waiting'), this.deps.handoffWaitMs ?? HANDOFF_WAIT_MS)
      target.waiters.push((value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
    return { outcome, targetId }
  }

  control(targetId, action) {
    const target = this.target(targetId)
    if (action === 'pause') {
      target.phase = 'paused'
    } else if (action === 'resume') {
      target.phase = 'available'
      if (target.handoff) {
        target.handoff = null
        if (![...this.targets.values()].some((other) => other.handoff)) this.deps.awake?.(false)
      }
      for (const waiter of target.waiters.splice(0)) waiter('resumed')
    }
    return this.state(targetId)
  }

  /** One frame for the phone: a picture, or (locked, or no picture) the app's elements. */
  async windowcast(targetId, { maxEdge = 1280, lockedElements = true } = {}) {
    this.requireEnabled()
    const target = this.target(targetId)
    const locked = await this.deps.probes.locked()
    const elementsOnly = locked && lockedElements
    const args = ['computer', 'get-app-state', '--app', target.app]
    if (elementsOnly) args.push('--no-screenshot')
    else args.push('--screenshot-format', 'jpeg', '--screenshot-max-edge', String(Math.min(2048, Math.max(320, Number(maxEdge) || 1280))))
    const result = await this.deps.runOrca(args)
    const snapshot = result.snapshot ?? {}
    target.appName = text(snapshot.app?.name, 120) || target.appName
    target.window = snapshot.window ?? null
    this.epoch += 1
    const shot = result.screenshot
    const elements = parseTree(snapshot.treeText)
    const picture = !elementsOnly && typeof shot?.data === 'string'
    target.frame = picture ? { epoch: this.epoch, width: shot.width, height: shot.height, scale: shot.scale || 1 } : null
    return {
      kind: picture ? 'frame' : 'elements',
      state: this.state(targetId),
      epoch: this.epoch,
      ...(picture ? { jpeg: shot.data, width: shot.width, height: shot.height } : {}),
      windowTitle: text(snapshot.window?.title, 200),
      elements,
      operable: elements.some((element) => element.enabled),
      elementsOnly: !picture,
      ...(locked ? { capture: 'locked' } : {})
    }
  }

  /** The person's input from the phone, sent in the background (never raising the window). */
  async input(targetId, input) {
    this.requireEnabled()
    const target = this.target(targetId)
    if (target.phase !== 'paused') target.phase = 'paused'
    const base = ['computer']
    if (input?.type === 'tap') {
      const frame = target.frame
      if (!frame || input.frame?.epoch !== frame.epoch) return { reason: 'stale-frame' }
      const x = Math.round((Number(input.fx) * frame.width) / frame.scale)
      const y = Math.round((Number(input.fy) * frame.height) / frame.scale)
      await this.deps.runOrca([...base, 'click', '--app', target.app, '--x', String(x), '--y', String(y), '--no-screenshot', ...(input.mouseButton === 'right' ? ['--mouse-button', 'right'] : [])])
      return { path: 'coordinate' }
    }
    if (input?.type === 'scroll') {
      const frame = target.frame
      if (!frame || input.frame?.epoch !== frame.epoch) return { reason: 'stale-frame' }
      const x = Math.round((Number(input.fx) * frame.width) / frame.scale)
      const y = Math.round((Number(input.fy) * frame.height) / frame.scale)
      const direction = input.direction === 'up' ? 'up' : 'down'
      await this.deps.runOrca([...base, 'scroll', '--app', target.app, '--x', String(x), '--y', String(y), '--direction', direction, '--no-screenshot'])
      return { path: 'coordinate' }
    }
    // The element list (shown while the Mac is locked): accessibility actions only.
    if (input?.type === 'element' && /^\d+$/.test(String(input.ref))) {
      if (input.action === 'setValue' && typeof input.value === 'string' && input.value.length <= 2000) {
        await this.deps.runOrca([...base, 'set-value', '--app', target.app, '--element-index', String(input.ref), '--value', input.value, '--no-screenshot'])
      } else {
        await this.deps.runOrca([...base, 'click', '--app', target.app, '--element-index', String(input.ref), '--no-screenshot'])
      }
      return { path: 'accessibility' }
    }
    if (input?.type === 'text' && typeof input.text === 'string' && input.text.length <= 2000) {
      await this.deps.runOrca([...base, 'type-text', '--app', target.app, '--text', input.text, '--no-screenshot'])
      return { path: 'text' }
    }
    if (input?.type === 'key' && ['Return', 'Tab', 'Escape', 'Delete', 'Left', 'Right'].includes(input.key)) {
      await this.deps.runOrca([...base, 'press-key', '--app', target.app, '--key', String(input.key), '--no-screenshot'])
      return { path: 'key' }
    }
    throw new Error('この入力は中継できません')
  }

  /** The phone's request inbox rows for apps handed to the person. */
  attention() {
    const items = [...this.targets.entries()]
      .filter(([, target]) => target.handoff)
      .map(([targetId, target], order) => ({
        id: `computer:${targetId}`,
        kind: 'computer-handoff',
        reason: `${target.appName}: ${target.handoff.reason}`,
        createdAt: target.handoff.requestedAt,
        order,
        target: { kind: 'computer-app', targetId },
        ...(target.handoff.kind === 'confirm' ? { irreversible: true } : {}),
        ...(target.handoff.worktreeId ? { worktreeId: target.handoff.worktreeId } : {})
      }))
    return items
  }

  /** agent.tool.before: refuse an agent's `orca computer` on an app the person holds or while they use the Mac. */
  async gateAgentTool(event) {
    if (event?.tool !== 'Bash') return null
    const command = typeof event.input?.command === 'string' ? event.input.command : ''
    const match = /\borca(?:-dev)?\s+computer\s+([a-z-]+)([^\n;&|]*)/.exec(command)
    if (!match || ['capabilities', 'list-apps', 'list-windows', 'permissions'].includes(match[1])) return null
    const app = /--app\s+("([^"]+)"|'([^']+)'|(\S+))/.exec(match[2])
    const appName = app ? (app[2] ?? app[3] ?? app[4]) : null
    const target = appName ? this.targets.get(targetIdOf(appName)) : null
    if (target?.phase === 'paused') {
      return {
        deny: target.handoff
          ? `computer_automation_paused: ${target.appName} は本人に渡しています（${target.handoff.reason}）。computer_handoff で待ち、戻されるまで操作しないでください。`
          : `computer_automation_paused: 本人が ${target.appName} を操作しています。戻されるまで待ってください。`
      }
    }
    if (match[1] !== 'get-app-state' && (await this.deps.probes.idleMs()) < PERSON_ACTIVE_MS) {
      return { deny: 'computer_person_active: 本人が Mac を操作中です。数秒待ってからやり直してください。' }
    }
    if (target) target.lastAgentAt = this.now()
    return null
  }
}
