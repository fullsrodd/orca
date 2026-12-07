// Handoff wait endings clear the worker's "本人待ち" without undoing the page's pause or handoff.
// A fake relay service and a fake host only; no socket, Chrome or worker is started.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ChromeCommands } from '../../plugins/orchimera-browser/worker/chrome/commands.mjs'
import { handoffStatus } from '../../plugins/orchimera-browser/worker/main.mjs'

const GRACE_MS = 30
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

class FakeService {
  constructor(ids) {
    this.listeners = new Set()
    this.pages = new Map(ids.map((id) => [id, { browserPageId: id, url: `https://example.test/${id}`, title: id }]))
    this.requests = []
    this.controls = []
  }
  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  emit(name, ...args) {
    for (const listener of this.listeners) listener[name]?.(...args)
  }
  getPage(id) {
    return this.pages.get(id)
  }
  requirePage(id) {
    const page = this.pages.get(id)
    if (!page) throw new Error(`no page ${id}`)
    return page
  }
  hasCapability(id, capability) {
    return capability === 'tab.mirror' && this.pages.has(id)
  }
  async request(id, fields) {
    this.requests.push({ id, ...fields })
    return {}
  }
  pushControl(id, control) {
    this.controls.push({ id, ...control })
  }
  pushNotice() {}
  isConnected() {
    return true
  }
  close(id) {
    const page = this.pages.get(id)
    this.pages.delete(id)
    this.emit('pageRemoved', page, 'closed')
  }
  lastControl(id) {
    return this.controls.filter((c) => c.id === id).at(-1)
  }
}

/** Wires commands to the status board exactly as worker/main.mjs does. */
function setup(ids) {
  const service = new FakeService(ids)
  const calls = []
  const orca = {
    host: {
      call: async (method, params) => {
        calls.push({ method, params })
        return { ok: true }
      }
    },
    log: () => {}
  }
  const status = handoffStatus(orca, () => service.isConnected())
  const events = { settled: [], waitEnded: [], announced: [] }
  const commands = new ChromeCommands({
    service,
    productionSites: () => [],
    announce: ({ pageId, reason }) => {
      events.announced.push(pageId)
      void status.notify(pageId, `${reason}（Chrome）`)
    },
    settled: (pageId) => {
      events.settled.push(pageId)
      void status.end(pageId)
    },
    waitEnded: (pageId) => {
      events.waitEnded.push(pageId)
      void status.end(pageId)
    },
    waiting: ({ pageId, reason }) => void status.waiting(pageId, `${reason}（Chrome）`),
    controlOptions: { waitEndedGraceMs: GRACE_MS }
  })
  const bar = () => calls.filter((c) => c.method === 'statusBar.update').at(-1)?.params.text
  const count = (method) => calls.filter((c) => c.method === method).length
  const mirrorOff = (id) => service.requests.filter((r) => r.id === id && r.op === 'tab.mirror' && r.on === false).length
  return { service, commands, events, bar, count, mirrorOff }
}

test('handback by the person settles once and clears the bar', async () => {
  const { service, commands, events, bar, count, mirrorOff } = setup(['a'])
  const pending = commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 5_000 })
  await tick(5)
  assert.equal(bar(), 'ブラウザ: 本人待ち 1')
  service.emit('personResume', 'a')
  assert.equal((await pending).outcome, 'resumed')
  await tick(GRACE_MS * 3)
  assert.deepEqual(events.settled, ['a'])
  assert.deepEqual(events.waitEnded, [])
  assert.equal(count('notifications.show'), 1)
  assert.equal(mirrorOff('a'), 1)
  assert.equal(bar(), 'ブラウザ: Chrome')
})

test('an expired wait clears the bar but keeps the page handed over and mirrored', async () => {
  const { service, commands, events, bar, count, mirrorOff } = setup(['a'])
  const result = await commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 1_000 })
  assert.equal(result.outcome, 'still_waiting')
  assert.equal(bar(), 'ブラウザ: 本人待ち 1')
  await tick(GRACE_MS * 4)
  assert.deepEqual(events.waitEnded, ['a'])
  assert.deepEqual(events.settled, [])
  assert.equal(bar(), 'ブラウザ: Chrome')
  const state = commands.control.read('a')
  assert.equal(state.phase, 'paused')
  assert.equal(state.handoff.reason, 'ログインしてください')
  assert.equal(service.lastControl('a').waitEnded, true)
  assert.equal(mirrorOff('a'), 0)

  // The person hands it back later: settled once, no second bar update for an already-cleared page.
  const updates = count('statusBar.update')
  service.emit('personResume', 'a')
  await tick(5)
  assert.deepEqual(events.settled, ['a'])
  assert.deepEqual(events.waitEnded, ['a'])
  assert.equal(count('statusBar.update'), updates)
  assert.equal(mirrorOff('a'), 1)
  assert.equal(count('notifications.show'), 1)
})

test('a person pause outlives the wait ending', async () => {
  const { service, commands, events, bar } = setup(['a'])
  const result = commands.handoff({ page: 'a', reason: '確認してください', timeoutMs: 1_000 })
  await tick(5)
  service.emit('personStop', 'a')
  assert.equal((await result).outcome, 'still_waiting')
  await tick(GRACE_MS * 4)
  assert.deepEqual(events.waitEnded, ['a'])
  assert.equal(bar(), 'ブラウザ: Chrome')
  assert.equal(commands.control.read('a').phase, 'paused')
  // Stopped by the person: the agent acting again must not take the page back.
  assert.throws(() => commands.control.assertAllowed('a'), { code: 'browser_automation_paused' })
  assert.equal(commands.control.read('a').phase, 'paused')
  assert.deepEqual(events.settled, [])
})

test('closing the tab settles it as closed, once', async () => {
  const { service, commands, events, bar } = setup(['a'])
  const pending = commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 5_000 })
  await tick(5)
  service.close('a')
  assert.equal((await pending).outcome, 'closed')
  await tick(GRACE_MS * 3)
  assert.deepEqual(events.settled, ['a'])
  assert.deepEqual(events.waitEnded, [])
  assert.equal(bar(), 'ブラウザ: Chrome')
})

test('closing a tab after its wait ended does not alert or repaint again', async () => {
  const { service, commands, events, count } = setup(['a'])
  await commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 1_000 })
  await tick(GRACE_MS * 4)
  const updates = count('statusBar.update')
  service.close('a')
  await tick(5)
  assert.deepEqual(events.waitEnded, ['a'])
  assert.deepEqual(events.settled, ['a'])
  assert.equal(count('statusBar.update'), updates)
})

test('one tab ending its wait leaves the other tab waiting', async () => {
  const { service, commands, events, bar } = setup(['a', 'b'])
  const a = commands.handoff({ page: 'a', reason: 'A を見てください', timeoutMs: 1_000 })
  const b = commands.handoff({ page: 'b', reason: 'B を見てください', timeoutMs: 10_000 })
  await tick(5)
  assert.equal(bar(), 'ブラウザ: 本人待ち 2')
  assert.equal((await a).outcome, 'still_waiting')
  await tick(GRACE_MS * 4)
  assert.deepEqual(events.waitEnded, ['a'])
  assert.equal(bar(), 'ブラウザ: 本人待ち 1')
  assert.equal(commands.control.read('b').phase, 'paused')
  assert.equal(service.lastControl('b').waitEnded, undefined)
  service.emit('personResume', 'b')
  assert.equal((await b).outcome, 'resumed')
  await tick(5)
  assert.deepEqual(events.settled, ['b'])
  assert.equal(bar(), 'ブラウザ: Chrome')
})

test('waiting again after the wait ended shows it without a second alert', async () => {
  const { service, commands, events, bar, count } = setup(['a'])
  await commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 1_000 })
  await tick(GRACE_MS * 4)
  assert.equal(bar(), 'ブラウザ: Chrome')
  const again = commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 1_000 })
  await tick(5)
  assert.equal(bar(), 'ブラウザ: 本人待ち 1')
  assert.equal(service.lastControl('a').waitEnded, undefined)
  assert.deepEqual(events.announced, ['a'])
  assert.equal(count('notifications.show'), 1)
  assert.equal((await again).outcome, 'still_waiting')
  await tick(GRACE_MS * 4)
  assert.deepEqual(events.waitEnded, ['a', 'a'])
  assert.equal(bar(), 'ブラウザ: Chrome')
  assert.equal(commands.control.read('a').phase, 'paused')
  assert.deepEqual(events.settled, [])
})

test('a throwing waitEnded listener does not undo the pause', async () => {
  const service = new FakeService(['a'])
  const commands = new ChromeCommands({
    service,
    productionSites: () => [],
    waitEnded: () => {
      throw new Error('host down')
    },
    controlOptions: { waitEndedGraceMs: GRACE_MS }
  })
  await commands.handoff({ page: 'a', reason: 'ログインしてください', timeoutMs: 1_000 })
  await tick(GRACE_MS * 4)
  assert.equal(commands.control.read('a').phase, 'paused')
  assert.equal(service.lastControl('a').waitEnded, true)
})
