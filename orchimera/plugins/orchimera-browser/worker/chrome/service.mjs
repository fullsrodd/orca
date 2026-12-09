// Every connected Chrome profile and the tabs in its Orchimera groups (ported from Orchimera's
// chrome-relay-service + page-registry + profiles). Loss of contact is `unverifiable`, not closed.
import { ChromeConnection } from './connection.mjs'
import { BrowserError, pageIdOf, REJOIN_WINDOW_MS } from './protocol.mjs'

const UNAVAILABLE = 'Chrome とつながっていません。Chrome が開いているか確かめてください。'

export class ChromeRelayService {
  constructor(options = {}) {
    this.options = options
    this.profiles = new Map()
    this.pages = new Map()
    this.lostTimers = new Map()
    this.listeners = new Set()
    // The last state shown on each tab, re-sent when its production mark changes.
    this.controls = new Map()
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(name, ...args) {
    for (const listener of this.listeners) {
      try {
        listener[name]?.(...args)
      } catch {
        // One broken subscriber must not starve the others.
      }
    }
  }

  accept(socket) {
    return new ChromeConnection(
      socket,
      {
        onHello: (connection, hello) => this.handleHello(connection, hello),
        onMessage: (connection, message) => this.handleMessage(connection, message),
        onClose: (connection) => this.handleClose(connection)
      },
      this.options
    )
  }

  isConnected() {
    return this.profiles.size > 0
  }

  status() {
    return {
      connected: this.isConnected(),
      profiles: [...this.profiles].map(([profileKey, p]) => ({
        profileKey,
        name: p.displayName ?? p.reportedName,
        extensionVersion: p.connection.hello?.extensionVersion ?? '',
        capabilities: p.connection.capabilities
      }))
    }
  }

  listPages() {
    return [...this.pages.values()]
  }

  getPage(pageId) {
    return this.pages.get(pageId) ?? null
  }

  requirePage(pageId) {
    const page = this.pages.get(pageId)
    if (!page) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${pageId} is not in the Orchimera tab group. The user may have taken it back; do not reopen it to retry.`
      )
    }
    return page
  }

  connectionOf(profileKey) {
    return this.profiles.get(profileKey)?.connection ?? null
  }

  setProfileName(profileKey, name) {
    const profile = this.profiles.get(profileKey)
    if (!profile) return false
    const displayName = name || undefined
    if (profile.displayName === displayName) return true
    profile.displayName = displayName
    for (const page of this.pages.values()) {
      if (page.profileKey === profileKey) page.profileName = profile.displayName ?? profile.reportedName
    }
    this.emit('pagesChanged')
    return true
  }

  /** Opens a tab in the Chrome window the person used last, inside the workspace's group. */
  async openTab(url, group) {
    const [profileKey, profile] = this.mostRecentProfile()
    const reply = await profile.connection.request({ op: 'tab.open', url, ...(group ? { group } : {}) })
    if (!reply || !Number.isInteger(reply.tab)) {
      throw new BrowserError('browser_error', 'Chrome did not report the new tab.')
    }
    const page = this.upsert(profileKey, {
      tab: reply.tab,
      url: typeof reply.url === 'string' && reply.url ? reply.url : url,
      title: typeof reply.title === 'string' ? reply.title : '',
      origin: 'agent'
    })
    this.emit('pagesChanged')
    return page
  }

  /** Asks the extension about a tab; refused while out of reach. */
  request(pageId, fields) {
    const page = this.requirePage(pageId)
    return this.liveConnection(page).request({ ...fields, tab: page.tab })
  }

  async cdp(pageId, method, params = {}, sessionId) {
    const page = this.requirePage(pageId)
    return this.liveConnection(page).cdp(page.tab, method, params, sessionId)
  }

  /** Before the agent leaves a page the person is not looking at, mute its leave-site dialog. */
  async prepareLeave(pageId) {
    await this.request(pageId, { op: 'tab.prepareLeave' }).catch(() => {})
  }

  hasCapability(pageId, capability) {
    const page = this.getPage(pageId)
    return Boolean(page && this.connectionOf(page.profileKey)?.capabilities.includes(capability))
  }

  pushControl(pageId, control) {
    this.controls.set(pageId, control)
    this.sendControl(pageId)
  }

  /** A short note on the tab itself (an action the person's own words approved). */
  pushNotice(pageId, notice) {
    const to = this.reach(pageId)
    to?.connection.send({ type: 'notice', tab: to.tab, ...notice })
  }

  refreshProductionMarks() {
    for (const pageId of this.controls.keys()) {
      this.sendControl(pageId)
    }
  }

  sendControl(pageId) {
    const to = this.reach(pageId)
    const control = this.controls.get(pageId)
    const page = this.pages.get(pageId)
    if (!to || !control || !page) {
      return
    }
    const message = { type: 'control', tab: to.tab, ...control }
    if (this.options.isProduction?.(page.url)) {
      message.production = true
    }
    to.connection.send(message)
  }

  stop() {
    for (const profile of this.profiles.values()) {
      profile.connection.close()
    }
    for (const timer of this.lostTimers.values()) {
      clearTimeout(timer)
    }
    this.lostTimers.clear()
  }

  reach(pageId) {
    const page = this.pages.get(pageId)
    const connection = page ? this.connectionOf(page.profileKey) : null
    return page && connection ? { connection, tab: page.tab } : null
  }

  liveConnection(page) {
    const connection = this.connectionOf(page.profileKey)
    if (!connection || page.liveness !== 'live') {
      throw new BrowserError('browser_relay_unavailable', UNAVAILABLE)
    }
    return connection
  }

  mostRecentProfile() {
    let best = null
    for (const entry of this.profiles) {
      if (!best || entry[1].focusedAt > best[1].focusedAt) {
        best = entry
      }
    }
    if (!best) {
      throw new BrowserError('browser_relay_unavailable', UNAVAILABLE)
    }
    return best
  }

  upsert(profileKey, tab) {
    const pageId = pageIdOf(profileKey, tab.tab)
    clearTimeout(this.lostTimers.get(pageId))
    this.lostTimers.delete(pageId)
    const page = {
      browserPageId: pageId,
      profileKey,
      profileName:
        this.profiles.get(profileKey)?.displayName ??
        this.profiles.get(profileKey)?.reportedName ??
        'Chrome',
      tab: tab.tab,
      url: tab.url,
      title: tab.title,
      origin: this.pages.get(pageId)?.origin ?? tab.origin,
      liveness: 'live'
    }
    this.pages.set(pageId, page)
    return page
  }

  remove(pageId, why) {
    const page = this.pages.get(pageId)
    if (!page) {
      return
    }
    this.pages.delete(pageId)
    this.controls.delete(pageId)
    this.emit('pageRemoved', page, why)
    this.emit('pagesChanged')
  }

  handleHello(connection, hello) {
    // A second connection for one profile replaces the first (an extension reload).
    const previous = this.profiles.get(hello.profileKey)
    this.profiles.set(hello.profileKey, {
      connection,
      reportedName: hello.profileName,
      displayName: previous?.displayName,
      focusedAt: Date.now()
    })
    if (previous && previous.connection !== connection) {
      previous.connection.close()
    }
    for (const tab of hello.tabs) {
      this.upsert(hello.profileKey, tab)
    }
    const reported = new Set(hello.tabs.map((tab) => tab.tab))
    for (const page of [...this.pages.values()]) {
      if (page.profileKey === hello.profileKey && !reported.has(page.tab)) {
        this.remove(page.browserPageId, 'detached')
      }
    }
    this.options.log?.(`[chrome] profile ${hello.profileKey} connected (extension ${hello.extensionVersion}, ${hello.tabs.length} tabs)`)
    this.emit('pagesChanged')
  }

  handleMessage(connection, message) {
    const profileKey = connection.hello?.profileKey
    const profile = profileKey ? this.profiles.get(profileKey) : undefined
    if (!profileKey || profile?.connection !== connection) {
      return
    }
    if (message.type === 'focus') {
      profile.focusedAt = message.at
      return
    }
    if (message.type === 'tab.added') {
      this.upsert(profileKey, message)
      this.emit('pagesChanged')
      return
    }
    if (!('tab' in message)) {
      return
    }
    const pageId = pageIdOf(profileKey, message.tab)
    const page = this.pages.get(pageId)
    if (!page) {
      return
    }
    switch (message.type) {
      case 'tab.updated': {
        const wasProduction = this.options.isProduction?.(page.url) ?? false
        page.url = message.url
        page.title = message.title
        if ((this.options.isProduction?.(page.url) ?? false) !== wasProduction) {
          this.sendControl(pageId)
        }
        this.emit('pagesChanged')
        return
      }
      case 'tab.removed':
        this.remove(pageId, message.why)
        return
      case 'site.permission':
        this.emit('sitePermission', pageId, message.permission)
        return
      case 'cdp.event':
        this.emit('cdpEvent', pageId, message.method, message.params, message.sessionId)
        return
      case 'cdp.detached':
        this.emit('debuggerDetached', pageId, message.reason)
        return
      case 'person.stop':
        this.emit('personStop', pageId)
        return
      case 'person.resume':
        this.emit('personResume', pageId)
        return
      case 'person.input':
        this.emit('personInput', pageId)
    }
  }

  handleClose(connection) {
    const profileKey = connection.hello?.profileKey
    if (!profileKey || this.profiles.get(profileKey)?.connection !== connection) {
      return
    }
    this.profiles.delete(profileKey)
    const window = this.options.rejoinWindowMs ?? REJOIN_WINDOW_MS
    for (const page of this.pages.values()) {
      if (page.profileKey !== profileKey) {
        continue
      }
      page.liveness = 'unverifiable'
      const timer = setTimeout(() => {
        this.lostTimers.delete(page.browserPageId)
        if (this.pages.get(page.browserPageId)?.liveness === 'unverifiable') {
          this.remove(page.browserPageId, 'lost')
        }
      }, window)
      timer.unref?.()
      this.lostTimers.set(page.browserPageId, timer)
    }
    this.emit('pagesChanged')
  }
}
