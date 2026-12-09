import assert from 'node:assert/strict'
import test from 'node:test'
import { ledgerPanelHandlers } from '../../plugins/orchimera-taskgod/worker/ledger-panel.mjs'

function harness() {
  const requests = []
  const launches = []
  const client = {
    request: async (method, path, options) => {
      requests.push({ method, path, options })
      if (path.startsWith('/context?')) {
        return { items: [{ id: 'work_1', title: '請求書', outcome: '送付完了' }] }
      }
      return { ok: true }
    },
    status: async () => ({ ok: true, api: 'https://taskgod.invalid' }),
    configure: async () => {},
    webUrl: async (path) => `https://taskgod.invalid${path}`
  }
  const orca = {
    host: {
      call: async (method, input) => {
        if (method === 'workspace.readContext') return { workspaceId: 'workspace-1' }
        if (method === 'agent.launch') {
          launches.push(input)
          return { terminalId: 'terminal-1' }
        }
        throw new Error(`unexpected host call: ${method}`)
      }
    }
  }
  return { handlers: ledgerPanelHandlers(orca, client), requests, launches }
}

test('person actions keep their TaskGod authority and validated targets', async () => {
  const { handlers, requests } = harness()
  await handlers['ledger.action']({ type: 'answer', askId: 'ask_1', label: 'はい' })
  await handlers['ledger.action']({ type: 'state', itemId: 'work_1', state: 'active' })
  assert.deepEqual(requests, [
    {
      method: 'POST',
      path: '/asks/ask_1/answer',
      options: { body: { label: 'はい' }, asPerson: true }
    },
    {
      method: 'POST',
      path: '/items/work_1/state',
      options: { body: { state: 'active' }, asPerson: true }
    }
  ])
  await assert.rejects(
    handlers['ledger.action']({ type: 'state', itemId: '../bad', state: 'active' }),
    /仕事IDが不正/
  )
})

test('consult launches the chosen native agent with the selected work context', async () => {
  const { handlers, launches } = harness()
  assert.deepEqual(await handlers['ledger.consult']({ itemId: 'work_1', agent: 'codex' }), {
    terminalId: 'terminal-1'
  })
  assert.equal(launches[0].workspaceId, 'workspace-1')
  assert.equal(launches[0].agent, 'codex')
  assert.match(launches[0].prompt, /仕事ID: work_1/)
  assert.match(launches[0].prompt, /請求書/)
})
