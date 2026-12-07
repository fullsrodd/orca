// Stands in for the Orchimera Chrome extension: an offscreen Electron window per "tab" (real
// Chromium, never shown), talking to the plugin through the real native host script over the
// same length-prefixed frames Chrome uses. Test commands arrive as JSON lines on stdin.
const { app, BrowserWindow } = require('electron')
const { spawn } = require('node:child_process')
const readline = require('node:readline')

const [hostScript, socketPath] = process.argv.slice(-2)
const ORIGIN = 'chrome-extension://anembhbibodfogjdihhiibnopjbdohgp/'
const tabs = new Map() // id -> { win, group, mirrored }
const controls = []
const requests = []
let nextTab = 100
let host

app.dock?.hide()
app.disableHardwareAcceleration()

function frame(message) {
  const body = Buffer.from(JSON.stringify(message))
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length)
  return Buffer.concat([head, body])
}
const post = (m) => host.stdin.write(frame(m))
const say = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)

function info(id) {
  const wc = tabs.get(id).win.webContents
  return { tab: id, url: wc.getURL(), title: wc.getTitle(), origin: 'agent' }
}

async function attach(id) {
  const t = tabs.get(id)
  if (t.mirrored) throw new Error('This tab is with the person (window mirror); CDP is off.')
  const dbg = t.win.webContents.debugger
  if (!dbg.isAttached()) {
    dbg.attach('1.3')
    dbg.on('message', (_e, method, params, sessionId) =>
      post({ type: 'cdp.event', tab: id, ...(sessionId ? { sessionId } : {}), method, params })
    )
    await dbg.sendCommand('Page.enable', {}).catch(() => {})
  }
  return dbg
}

async function openTab(url) {
  const id = nextTab++
  const win = new BrowserWindow({ show: false, width: 1000, height: 700, webPreferences: { offscreen: true } })
  tabs.set(id, { win, mirrored: false })
  win.webContents.on('did-navigate', () => post({ type: 'tab.updated', ...info(id) }))
  win.webContents.on('page-title-updated', () => post({ type: 'tab.updated', ...info(id) }))
  await win.loadURL(url).catch(() => {})
  return id
}

async function onMessage(m) {
  if (m.type === 'welcome' || m.type === 'reject') return say({ event: m.type, ...m })
  if (m.type === 'ping') return post({ type: 'pong' })
  if (m.type === 'control') return controls.push(m)
  if (m.type === 'notice') return say({ event: 'notice', ...m })
  if (m.type === 'cdp') {
    try {
      if (!tabs.has(m.tab)) throw new Error(`Tab ${m.tab} is not in the Orchimera group.`)
      const dbg = await attach(m.tab)
      const result = await dbg.sendCommand(m.method, m.params ?? {}, m.sessionId)
      post({ type: 'cdp.result', id: m.id, result: result ?? {} })
    } catch (error) {
      post({ type: 'cdp.result', id: m.id, error: { message: String(error.message ?? error) } })
    }
    return
  }
  if (m.type === 'request') {
    requests.push(m)
    const reply = (result) => post({ type: 'result', id: m.id, result })
    const t = tabs.get(m.tab)
    if (m.op === 'tab.open') {
      const id = await openTab(m.url)
      tabs.get(id).group = m.group ?? 'Orchimera'
      return reply(info(id))
    }
    if (!t) return post({ type: 'result', id: m.id, error: { code: 'browser_tab_not_found', message: 'not in group' } })
    if (m.op === 'tab.close') {
      t.win.destroy()
      tabs.delete(m.tab)
      reply({ closed: true })
      return post({ type: 'tab.removed', tab: m.tab, why: 'closed' })
    }
    if (m.op === 'tab.group') {
      t.group = m.group
      return reply({ grouped: true })
    }
    if (m.op === 'tab.prepareLeave') return reply({ muted: false })
    if (m.op === 'tab.mirror') {
      t.mirrored = m.on === true
      if (t.mirrored && t.win.webContents.debugger.isAttached()) {
        t.win.webContents.debugger.detach()
        post({ type: 'cdp.detached', tab: m.tab, reason: 'mirror' })
      }
      return reply({ mirrored: t.mirrored })
    }
    return reply({})
  }
}

app.whenReady().then(() => {
  host = spawn(process.execPath, [hostScript, '--socket', socketPath, ORIGIN], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  let buffer = Buffer.alloc(0)
  host.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const len = buffer.readUInt32LE(0)
      const m = JSON.parse(buffer.subarray(4, 4 + len))
      buffer = buffer.subarray(4 + len)
      void onMessage(m)
    }
  })
  host.on('exit', (code) => say({ event: 'host-exit', code }))
  const capabilities = (process.env.FAKE_CAPS ?? 'cdp.sessionId,tabGroups,screencast,tabs.lend,tabGroups.named,tab.mirror').split(',')
  post({ type: 'hello', protocol: Number(process.env.FAKE_PROTOCOL ?? 1), extensionVersion: '0.2.8', capabilities, profileKey: 'testprofile', profileName: 'Test', tabs: [] })
  say({ event: 'ready' })
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const c = JSON.parse(line)
    if (c.do === 'person') post({ type: c.kind, tab: c.tab })
    else if (c.do === 'permission') post({ type: 'site.permission', tab: c.tab, permission: c.permission })
    else if (c.do === 'state') say({ event: 'state', controls: controls.slice(-c.last || -5), requests: requests.map((r) => ({ op: r.op, tab: r.tab, on: r.on, group: r.group })), tabs: [...tabs].map(([id, t]) => ({ id, group: t.group, mirrored: t.mirrored })) })
    else if (c.do === 'quit') app.exit(0)
  })
})
app.on('window-all-closed', () => {})
