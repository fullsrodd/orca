import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { OrcaBotVoiceAdapter, conversationItems } from '../../components/dot-bots-bridge/voice-bridge-adapter.mjs'

async function fakeAdapter() {
  const home = await mkdtemp(join(tmpdir(), 'dot-voice-adapter-'))
  const root = join(home, '.orca', 'bots', 'dot')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'SOUL.md'), '落ち着いて答える。\n')
  await writeFile(join(root, 'MEMORY.md'), '- 朝は急がせない\n')
  const sent = []
  const client = {
    findBot: async () => ({ id: 'bot-1', name: 'dot', folder: 'dot' }),
    homeChat: async (bot) => { assert.equal(bot.id, 'bot-1'); return 'home-1' },
    history: async () => ({
      latestTurn: { turn: { state: 'completed' } },
      items: [
        { observedAt: 100, body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '聞こえる？' }] } },
        { observedAt: 101, body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: '聞こえるよ。' }] } }
      ]
    }),
    send: async (sessionId, text) => { sent.push({ sessionId, text }); return { sent: true } }
  }
  return { adapter: new OrcaBotVoiceAdapter({ home, client }), sent, client }
}

test('implements voice-bridge DotLink with Bot Home Chat RPC', async () => {
  const { adapter, sent } = await fakeAdapter()
  await adapter.post('明日の予定を教えて')
  assert.deepEqual(sent, [{ sessionId: 'home-1', text: '明日の予定を教えて' }])
  assert.deepEqual((await adapter.replies(0)).items.map((item) => item.kind), ['user', 'dot'])
})

test('passes SOUL, MEMORY and recent Home Chat through the existing voice contract', async () => {
  const { adapter } = await fakeAdapter()
  const profile = await adapter.profile()
  assert.equal(profile.name, 'dot')
  assert.equal(profile.instructions, '落ち着いて答える。')
  assert.deepEqual(profile.memories, ['- 朝は急がせない'])
  assert.equal((await adapter.replies(0)).items.some((item) => item.text === '聞こえる？'), true)
})

test('uses stable synthetic ids without reading the Bot database', () => {
  const entries = [
    { kind: 'message', role: 'user', text: '質問', at: 42 },
    { kind: 'message', role: 'assistant', text: '返事', at: 43 }
  ]
  assert.deepEqual(conversationItems(entries), conversationItems(entries))
  assert.notEqual(conversationItems(entries)[0].id, conversationItems(entries)[1].id)
})

test('reports a running Home Chat as thinking', async () => {
  const { adapter, client } = await fakeAdapter()
  client.history = async () => ({ items: [], latestTurn: { turn: { state: 'running' } } })
  assert.deepEqual((await adapter.replies(0)).presence, { state: 'thinking' })
})
