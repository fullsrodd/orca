import assert from 'node:assert/strict'
import test from 'node:test'
import { historyMessages, OrcaRuntimeClient, runtimeRequest, sendFingerprint } from '../../components/dot-bots-bridge/orca-runtime-client.mjs'

const page = (overrides = {}) => ({
  sessionId: 'home-1',
  fence: 4,
  items: [],
  submissions: [],
  latestTurn: null,
  ...overrides
})

test('omits the params key for a params-less RPC', () => {
  assert.deepEqual(runtimeRequest('auth', 'bots.list', undefined, 'r1'), {
    id: 'r1', authToken: 'auth', method: 'bots.list'
  })
  assert.deepEqual(runtimeRequest('auth', 'bots.chat.open', { botId: 'bot-1' }, 'r2'), {
    id: 'r2', authToken: 'auth', method: 'bots.chat.open', params: { botId: 'bot-1' }
  })
})

test('uses public Bots RPCs and reuses the existing Home Chat id', async () => {
  const calls = []
  const client = new OrcaRuntimeClient({ call: async (method, params) => {
    calls.push({ method, params })
    if (method === 'bots.list') {
      assert.equal(params, undefined)
      return { bots: [{ id: 'bot-1', name: 'dot', folder: 'dot', chatSessionId: 'home-1' }] }
    }
    if (method === 'agentSession.history') return { ok: true, page: page() }
    throw new Error(`unexpected ${method}`)
  } })
  const bot = await client.findBot('DOT')
  assert.equal(await client.homeChat(bot), 'home-1')
  assert.equal((await client.history('home-1')).fence, 4)
  assert.deepEqual(calls.map((entry) => entry.method), ['bots.list', 'agentSession.history'])
})

test('opens a Home Chat through public RPC only when the bot has none', async () => {
  const calls = []
  const client = new OrcaRuntimeClient({ call: async (method, params) => {
    calls.push({ method, params })
    return { sessionId: 'home-new' }
  } })
  assert.equal(await client.homeChat({ id: 'bot-1' }), 'home-new')
  assert.deepEqual(calls, [{ method: 'bots.chat.open', params: { botId: 'bot-1' } }])
})

test('sends with the current fence, canonical body fingerprint and submission receipt', async () => {
  const calls = []
  const client = new OrcaRuntimeClient({ call: async (method, params) => {
    calls.push({ method, params })
    if (method === 'agentSession.history') return { ok: true, page: page() }
    if (method === 'agentSession.send') {
      return { ok: true, value: { clientMessageId: 'client-1', submission: { dispatchState: 'accepted' } } }
    }
    throw new Error(`unexpected ${method}`)
  } })
  const result = await client.send('home-1', ' 質問 ')
  assert.equal(result.sent, true)
  const sent = calls.find((entry) => entry.method === 'agentSession.send').params
  const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '質問' }] }
  assert.equal(sent.envelope.expectedRuntimeFence, 4)
  assert.equal(sent.envelope.payloadFingerprint, sendFingerprint('home-1', body))
  assert.equal(sent.envelope.payloadFingerprint, '46a0bad1bd7b535215b776008477d83909dcce477f978aa1c0b4ed52a42aebc0')
  assert.deepEqual(sent.body, body)
  assert.equal('delivery' in sent, false)
  assert.deepEqual(calls.map((entry) => entry.method), ['agentSession.history', 'agentSession.send'])
})

test('does not send empty text and refuses a write without a submission receipt', async () => {
  let calls = 0
  const empty = new OrcaRuntimeClient({ call: async () => { calls++; return {} } })
  assert.deepEqual(await empty.send('home-1', '  '), { sent: false, reason: 'empty' })
  assert.equal(calls, 0)

  const client = new OrcaRuntimeClient({ call: async (method) => {
    if (method === 'agentSession.history') return { ok: true, page: page() }
    return { ok: true, value: { clientMessageId: 'client-1' } }
  } })
  await assert.rejects(client.send('home-1', '質問'), /記録を確認できません/)
})

test('extracts user and assistant text from structured history', () => {
  const messages = historyMessages(page({ items: [
    { observedAt: 10, body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '質問' }] } },
    { observedAt: 11, body: { kind: 'tool', blocks: [] } },
    { observedAt: 12, body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '返事' }] } }
  ] }))
  assert.deepEqual(messages, [
    { role: 'user', text: '質問', at: 10 },
    { role: 'assistant', text: '返事', at: 12 }
  ])
})
