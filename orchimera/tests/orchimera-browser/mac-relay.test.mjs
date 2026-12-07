// Mac-app relay: a handed-over app stops the agent's `orca computer` until the person gives it back,
// a locked Mac is offered as elements, and a tap lands on the window point of the frame it was made on.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MacRelay, parseTreeLine } from '../../plugins/orchimera-browser/worker/computer/mac-relay.mjs'

test('handoff pauses the app for the agent, the phone operates it, resume gives it back', async () => {
  const calls = []
  let locked = false
  const relay = new MacRelay({
    enabled: () => true,
    probes: { locked: async () => locked, idleMs: async () => 60_000 },
    runOrca: async (args) => {
      calls.push(args)
      return {
        snapshot: { app: { name: '請求書' }, window: { title: '11月' }, treeText: 'App=x (pid 1)\n\n0 window 11月\n\t1 button 送信\n\t2 text field (disabled) 宛先' },
        screenshot: args.includes('--no-screenshot') ? null : { data: 'AAAA', width: 800, height: 600, scale: 2 }
      }
    }
  })
  const bash = (command) => ({ tool: 'Bash', input: { command } })
  const waiting = relay.handoff({ app: 'com.example.invoices', reason: 'ログインしてください', kind: 'login' })
  await new Promise((r) => setImmediate(r))
  const targetId = 'app:com.example.invoices'
  assert.match((await relay.gateAgentTool(bash('orca computer click --app com.example.invoices --x 1 --y 2'))).deny, /computer_automation_paused/)
  assert.equal(await relay.gateAgentTool(bash('orca computer click --app com.other.app --x 1 --y 2')), null)
  assert.equal(relay.attention()[0].target.targetId, targetId)

  const cast = await relay.windowcast(targetId, { maxEdge: 1280 })
  assert.equal(cast.kind, 'frame')
  await relay.input(targetId, { type: 'tap', fx: 0.5, fy: 0.5, frame: { epoch: cast.epoch } })
  assert.deepEqual(calls.at(-1).slice(0, 8), ['computer', 'click', '--app', 'com.example.invoices', '--x', '200', '--y', '150'])
  assert.deepEqual(await relay.input(targetId, { type: 'tap', fx: 0.5, fy: 0.5, frame: { epoch: cast.epoch - 1 } }), { reason: 'stale-frame' })

  locked = true
  const lockedCast = await relay.windowcast(targetId, { lockedElements: true })
  assert.equal(lockedCast.kind, 'elements')
  assert.ok(calls.at(-1).includes('--no-screenshot'))
  assert.deepEqual(lockedCast.elements.map((e) => [e.ref, e.kind, e.label, e.enabled]), [['0', 'window', '11月', true], ['1', 'button', '送信', true], ['2', 'text', 'field 宛先', false]])

  relay.control(targetId, 'resume')
  assert.deepEqual(await waiting, { outcome: 'resumed', targetId })
  assert.equal(await relay.gateAgentTool(bash('orca computer click --app com.example.invoices --x 1 --y 2')), null)
  assert.equal(relay.attention().length, 0)
})

test('the phone gets nothing until the person turns the relay on at the Mac', async () => {
  const relay = new MacRelay({ enabled: () => false, probes: { locked: async () => false, idleMs: async () => 1e9 }, runOrca: async () => ({}) })
  relay.remember('Finder')
  await assert.rejects(relay.windowcast('app:finder'), /中継は切れています/)
  assert.equal(parseTreeLine('not a row'), null)
})
