// The orca-browser tools for `chrome:` pages: each agent action runs under the page's gate, keeps
// the tab painting, and reports dialogs answered on its behalf (ported from Orchimera's
// chrome-relay-tab-commands / -action-commands / -dialogs / chrome-tab-in-view).
import { PageControl } from './control.mjs'
import { IrreversibleGate, decideDialog, dialogNotice } from './guard.mjs'
import * as page from './page-cdp.mjs'
import { BrowserError } from './protocol.mjs'
import { PageWorktrees } from './page-worktrees.mjs'

const HANDOFF_MAX_MS = 600_000
const REASON_MAX = 200
// Shorter than the extension's 20 s debugger idle detach, which drops the emulation anyway.
const IN_VIEW_LINGER_MS = 15_000
const PAINT = `new Promise((done) => { const t = setTimeout(done, 500); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); done() })) })`
const PERMISSION_LABEL = {
  notifications: '通知', geolocation: '位置情報', camera: 'カメラ', microphone: 'マイク',
  clipboard: 'クリップボード', midi: 'MIDI 機器', other: '機能の利用'
}

export function normalizeUrl(raw) {
  const text = String(raw ?? '').trim()
  if (text === 'about:blank') return text
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : /^[^\s/]+\.[^\s/]+/.test(text) || text.startsWith('localhost') ? `https://${text}` : ''
  try {
    const url = new URL(candidate)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {}
  throw new BrowserError('invalid_argument', `Unsupported browser URL: ${raw}`)
}

export class ChromeCommands {
  /**
   * deps: service, productionSites(), announce({ pageId, reason, worktreeId }),
   * settled(pageId), waitEnded(pageId), waiting({ pageId, reason, worktreeId }),
   * groupLabel(worktreeId) → Promise<string|undefined>,
   * pageWorktreesPath: the file that keeps tab ↔ workspace links across restarts (null: memory only)
   */
  constructor(deps) {
    this.deps = deps
    this.service = deps.service
    this.refs = new Map()
    this.notices = new Map()
    this.worktrees = deps.pageWorktrees ?? new PageWorktrees(deps.pageWorktreesPath ?? null)
    // Connections whose first tab list was already matched against the kept links.
    this.reconciled = new WeakSet()
    this.groups = new Map()
    this.lingering = new Map()
    this.gate = new IrreversibleGate(deps.productionSites, (id, approved) =>
      this.service.pushNotice(id, { title: '本人の承認で実行します', text: `「${approved.match.label}」: ${approved.approval}` })
    )
    this.control = new PageControl(this.service, {
      onHandoffSettled: (id) => this.handoffSettled(id),
      // The page stays the person's (mirror, pause, approvals untouched); only "waiting" ends.
      onWaitEnded: (id) => this.deps.waitEnded?.(id),
      ...(deps.controlOptions ?? {})
    })
    this.service.subscribe({
      pageRemoved: (p) => {
        const id = p.browserPageId
        this.refs.delete(id)
        this.notices.delete(id)
        this.worktrees.delete(id)
        this.groups.delete(id)
        this.gate.forget(id)
        clearTimeout(this.lingering.get(id))
        this.lingering.delete(id)
      },
      pagesChanged: () => this.reconcileWorktrees(),
      cdpEvent: (id, method, params, sessionId) => {
        // Child sessions (iframes) report the same dialog the page does.
        if (method === 'Page.javascriptDialogOpening' && !sessionId) void this.onDialog(id, params ?? {})
      },
      sitePermission: (id, permission) => this.onSitePermission(id, permission)
    })
  }

  /**
   * A profile's first tab list after it (re)connects is all its tabs: links kept for tabs it no
   * longer has were closed while the worker was down (or Chrome restarted), so they go.
   */
  reconcileWorktrees() {
    try {
      const profiles = this.service.status?.().profiles ?? []
      if (!profiles.length) return
      const listed = this.service.listPages?.() ?? []
      for (const { profileKey } of profiles) {
        const connection = this.service.connectionOf?.(profileKey)
        if (!connection || typeof connection !== 'object' || this.reconciled.has(connection)) continue
        this.reconciled.add(connection)
        this.worktrees.retainProfile(profileKey, new Set(listed.filter((p) => p.profileKey === profileKey).map((p) => p.browserPageId)))
      }
    } catch {
      // Matching is best effort: a link to a closed tab is dropped when Chrome reports it removed.
    }
  }

  status() {
    return this.service.status()
  }

  pages() {
    return this.service.listPages().map((p) => ({
      browserPageId: p.browserPageId,
      url: p.url,
      title: p.title,
      browser: 'chrome',
      profile: p.profileName,
      liveness: p.liveness,
      phase: this.control.read(p.browserPageId).phase,
      worktreeId: this.worktrees.get(p.browserPageId) ?? null
    }))
  }

  async open({ url, worktreeId }) {
    const target = normalizeUrl(url)
    const group = worktreeId ? await this.deps.groupLabel?.(worktreeId).catch(() => undefined) : undefined
    const opened = await this.service.openTab(target, group)
    if (worktreeId) this.worktrees.set(opened.browserPageId, worktreeId)
    if (group) this.groups.set(opened.browserPageId, group)
    return { browserPageId: opened.browserPageId, url: opened.url, title: opened.title }
  }

  /** A tab the person handed over gets the workspace's group the first time an agent uses it. */
  async claim(id, worktreeId) {
    if (!worktreeId || this.worktrees.get(id) === worktreeId) return
    this.worktrees.set(id, worktreeId)
    const group = await this.deps.groupLabel?.(worktreeId).catch(() => undefined)
    if (group && this.groups.get(id) !== group && this.service.hasCapability(id, 'tabGroups.named')) {
      this.groups.set(id, group)
      await this.service.request(id, { op: 'tab.group', group }).catch(() => {})
    }
  }

  navigate({ page: id, url, approval }) {
    const target = normalizeUrl(url)
    return this.act(id, async (cdp, note) => {
      note(this.gate.checkNavigation(id, target, approval))
      await this.service.prepareLeave(id)
      const nav = await cdp('Page.navigate', { url: target })
      if (nav?.errorText) throw new BrowserError('browser_navigation_failed', `Navigation failed: ${nav.errorText}`)
      await page.waitForLoad(cdp)
      return page.location(cdp)
    })
  }

  back({ page: id }) {
    return this.act(id, async (cdp) => {
      const history = await cdp('Page.getNavigationHistory', {})
      const entry = history?.entries?.[history.currentIndex - 1]
      if (!entry) throw new BrowserError('browser_error', 'There is no earlier page in this tab.')
      await this.service.prepareLeave(id)
      await cdp('Page.navigateToHistoryEntry', { entryId: entry.id })
      await page.waitForLoad(cdp)
      return page.location(cdp)
    })
  }

  snapshot({ page: id }) {
    return this.act(id, async (cdp) => {
      const shot = await page.takeSnapshot(cdp)
      const where = await page.location(cdp)
      this.refs.set(id, shot.refs)
      this.gate.rememberSnapshot(id, shot.refs, shot.text, where.url)
      return { browserPageId: id, ...where, snapshot: shot.text }
    })
  }

  screenshot({ page: id, format }) {
    const kind = format === 'png' ? 'png' : 'jpeg'
    return this.act(id, async (cdp) => {
      const shot = await cdp('Page.captureScreenshot', { format: kind, ...(kind === 'jpeg' ? { quality: 80 } : {}) })
      if (typeof shot?.data !== 'string') throw new BrowserError('browser_error', 'Chrome returned no screenshot')
      return { data: shot.data, format: kind }
    })
  }

  click({ page: id, element, approval }) {
    return this.act(id, async (cdp, note) => {
      note(await this.gate.checkClick(id, element, this.probe(id, cdp), approval))
      await page.clickNode(cdp, await page.resolveElement(cdp, this.refs.get(id), element))
      return { clicked: element }
    })
  }

  fill({ page: id, element, value }) {
    return this.act(id, async (cdp) => {
      await page.fillNode(cdp, await page.resolveElement(cdp, this.refs.get(id), element), String(value))
      return { filled: element }
    })
  }

  type({ page: id, text }) {
    return this.act(id, async (cdp) => {
      await page.insertText(cdp, String(text))
      return { typed: true }
    })
  }

  select({ page: id, element, value }) {
    return this.act(id, async (cdp) => {
      await page.selectNode(cdp, await page.resolveElement(cdp, this.refs.get(id), element), String(value))
      return { selected: value }
    })
  }

  check({ page: id, element, checked = true }) {
    return this.act(id, async (cdp) => {
      const node = await page.resolveElement(cdp, this.refs.get(id), element)
      if ((await page.isChecked(cdp, node)) !== checked) await page.clickNode(cdp, node)
      return { checked }
    })
  }

  scroll({ page: id, direction, amount = 600 }) {
    return this.act(id, async (cdp) => {
      await page.wheelAtMiddle(cdp, direction === 'up' ? -amount : amount)
      return { scrolled: direction }
    })
  }

  press({ page: id, key, approval }) {
    return this.act(id, async (cdp, note) => {
      // Enter in a form submits it: the form's own submit button decides.
      note(await this.gate.checkEnter(id, key, this.probe(id, cdp), approval))
      await page.pressKey(cdp, key)
      return { pressed: key }
    })
  }

  wait({ page: id, text, url, selector, timeoutMs = 30_000 }) {
    return this.act(id, async (cdp) => {
      await page.waitFor(cdp, { text, url, selector }, timeoutMs)
      return { waited: true }
    })
  }

  async close({ page: id }) {
    if (!this.service.getPage(id)) return { closed: false }
    await this.service.prepareLeave(id)
    await this.service.request(id, { op: 'tab.close' })
    return { closed: true }
  }

  /** Hand the tab to the person and wait until they hand it back, it closes, or the wait ends. */
  async handoff({ page: id, reason, timeoutMs }) {
    const text = String(reason ?? '').replace(/\s+/g, ' ').trim()
    if (!text) throw new BrowserError('browser_handoff_reason_required', 'Say what the user needs to do on the page.')
    const why = text.length <= REASON_MAX ? text : `${text.slice(0, REASON_MAX - 1)}…`
    this.service.requirePage(id)
    const { state, created } = this.control.handoff(id, why)
    if (created) {
      this.deps.announce?.({ pageId: id, reason: state.handoff?.reason ?? why, worktreeId: this.worktrees.get(id) })
    } else {
      // Waiting again (e.g. after the wait ended): show it, without a second alert.
      this.deps.waiting?.({ pageId: id, reason: state.handoff?.reason ?? why, worktreeId: this.worktrees.get(id) })
    }
    // The person signs in on a plain Chrome tab: sign-in pages refuse a debugged tab and Chrome
    // hides saved passwords from it. The extension re-attaches when the agent acts again.
    if (this.service.hasCapability(id, 'tab.mirror')) {
      await this.service.request(id, { op: 'tab.mirror', on: true }).catch(() => {})
    }
    const wait = Math.min(HANDOFF_MAX_MS, Math.max(1_000, Math.floor(Number(timeoutMs) || HANDOFF_MAX_MS)))
    const outcome = await this.control.waitForRelease(id, wait)
    const now = this.service.getPage(id)
    return {
      outcome,
      browserPageId: id,
      reason: state.handoff?.reason ?? why,
      ...(outcome !== 'closed' && now ? { url: now.url, title: now.title } : {})
    }
  }

  handoffSettled(id) {
    if (this.service.getPage(id) && this.service.hasCapability(id, 'tab.mirror')) {
      void this.service.request(id, { op: 'tab.mirror', on: false }).catch(() => {})
    }
    this.deps.settled?.(id)
  }

  async act(id, run) {
    this.service.requirePage(id)
    const cdp = (method, params = {}) => this.service.cdp(id, method, params)
    const notes = []
    const note = (n) => n && notes.push(n)
    const result = await this.control.run(id, async () => {
      await this.inView(id, cdp)
      return run(cdp, note)
    })
    notes.push(...(this.notices.get(id) ?? []))
    this.notices.delete(id)
    return notes.length ? { ...result, notice: notes.join(' ') } : result
  }

  /**
   * A background tab runs no requestAnimationFrame: a dialog that opens on the next frame never
   * appears and the first click on an unpainted tab is dropped. Focus emulation, then two frames.
   */
  async inView(id, cdp) {
    clearTimeout(this.lingering.get(id))
    const timer = setTimeout(() => {
      this.lingering.delete(id)
      // Emulation changes what the page sees: off once nobody needs it.
      if (this.service.getPage(id)) void cdp('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {})
    }, IN_VIEW_LINGER_MS)
    timer.unref?.()
    this.lingering.set(id, timer)
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
    await cdp('Runtime.evaluate', { expression: PAINT, awaitPromise: true, returnByValue: true }).catch(() => {})
  }

  probe(id, cdp) {
    return {
      // A read that fails stops the action instead of counting as "nothing found" (guard.mjs).
      failClosed: true,
      url: () => this.service.getPage(id)?.url ?? '',
      evaluate: (expression) => page.evaluate(cdp, expression),
      selectorText: async (element) => page.elementText(cdp, await page.resolveElement(cdp, this.refs.get(id), element))
    }
  }

  pushNotice(id, text) {
    const list = this.notices.get(id) ?? []
    list.push(text)
    this.notices.set(id, list.slice(-5))
  }

  handOver(id, reason, notice) {
    const { state, created } = this.control.handoff(id, reason)
    if (created && state.handoff) {
      this.deps.announce?.({ pageId: id, reason: state.handoff.reason, worktreeId: this.worktrees.get(id) })
    }
    this.pushNotice(id, notice)
  }

  onSitePermission(id, permission) {
    const state = this.control.read(id)
    if (state.phase !== 'available' || !state.agentRecentlyActive) return
    const label = PERMISSION_LABEL[permission] ?? PERMISSION_LABEL.other
    this.handOver(
      id,
      `サイトが${label}の許可を求めています。Mac の Chrome で、許可するかどうかを選んでください`,
      `サイトが${label}の許可を求めたので、本人に渡しました。許可はAIが答えるものではありません。handoff を呼んで本人を待ってください。`
    )
  }

  async onDialog(id, params) {
    const type = params.type ?? 'alert'
    const decision = decideDialog({
      type,
      message: params.message,
      defaultPrompt: params.defaultPrompt,
      personInControl: this.control.read(id).phase !== 'available',
      production: this.gate.isProduction(this.service.getPage(id)?.url ?? '')
    })
    if (decision.kind === 'leave') return
    if (decision.kind === 'person') {
      this.handOver(id, decision.reason, `ページが取り消せない操作の確認を出したので、本人に渡しました（${decision.reason}）。handoff を呼んで本人を待ってください。`)
      return
    }
    // Noted first: the action that raised the dialog returns as soon as it is answered.
    this.pushNotice(id, dialogNotice(type, params.message, decision.accept))
    await this.service
      .cdp(id, 'Page.handleJavaScriptDialog', { accept: decision.accept, ...(decision.promptText === undefined ? {} : { promptText: decision.promptText }) })
      // The person, or another debugger client, answered first.
      .catch(() => {})
  }
}
