// The phone's ledger: the person's actions go as the person, reads never do, and ids cannot reach other paths.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobileLedgerHandlers } from '../../plugins/orchimera-taskgod/worker/mobile-ledger.mjs'

test('reads are plain, actions are the person, and a path in an id is refused', async () => {
  const calls = []
  const client = { request: async (method, path, opts) => (calls.push({ method, path, asPerson: opts?.asPerson === true }), '<p>ok</p>') }
  const h = mobileLedgerHandlers(client)
  const ask = '3f1c2a7e-0000-4000-8000-000000000001'
  await h['mobile.ledger.overview']()
  await h['mobile.ledger.personViewer']({ tab: 'attention' })
  await h['mobile.ledger.personAction']({ type: 'answer', askId: ask, label: 'はい' })
  assert.deepEqual(calls, [
    { method: 'GET', path: '/overview', asPerson: false },
    { method: 'GET', path: '/viewer.html?all=1&actions=1&embedded=1&tab=attention', asPerson: false },
    { method: 'POST', path: `/asks/${ask}/answer`, asPerson: true }
  ])
  await assert.rejects(h['mobile.ledger.personAction']({ type: 'answer', askId: '../items', label: 'x' }))
  await assert.rejects(h['mobile.ledger.personAction']({ type: 'state', itemId: ask, state: 'done' }))
})
