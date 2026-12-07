import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildVoiceInstructions, readBotContext } from '../../components/dot-bots-bridge/bot-context.mjs'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'dot-bot-context-'))
  const root = join(home, '.orca', 'bots', 'dot')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'SOUL.md'), '短く、本人の言葉で答える。\n')
  await writeFile(join(root, 'MEMORY.md'), '- 出社は月・火・金\n')
  return { home, root }
}

test('builds voice context from SOUL, MEMORY and Home Chat without changing files', async () => {
  const { home, root } = await fixture()
  const beforeSoul = await readFile(join(root, 'SOUL.md'), 'utf8')
  const beforeMemory = await readFile(join(root, 'MEMORY.md'), 'utf8')
  const context = await readBotContext({
    bot: { id: 'bot-1', name: 'dot', folder: 'dot' },
    home,
    chats: [{ home: true, lastAsked: '古い質問', lastSaid: '古い返事' }],
    entries: [
      { kind: 'message', role: 'user', text: '明日は出社？' },
      { kind: 'tool', name: 'calendar' },
      { kind: 'message', role: 'assistant', text: 'はい、金曜なので出社です。' }
    ]
  })
  const prompt = buildVoiceInstructions(context)
  assert.match(prompt, /短く、本人の言葉/)
  assert.match(prompt, /出社は月・火・金/)
  assert.match(prompt, /明日は出社？/)
  assert.equal(await readFile(join(root, 'SOUL.md'), 'utf8'), beforeSoul)
  assert.equal(await readFile(join(root, 'MEMORY.md'), 'utf8'), beforeMemory)
})

test('refuses a bot folder that could escape the official home', async () => {
  await assert.rejects(
    readBotContext({ bot: { id: 'bot-1', name: 'dot', folder: '../secret' }, chats: [] }),
    /ホーム名が不正/
  )
})
