import assert from 'node:assert/strict'
import test from 'node:test'
import { QuickAskState } from '../../components/dot-bots-bridge/quick-ask-state.mjs'

test('the same shortcut toggles visibility and hide preserves the draft', () => {
  const state = new QuickAskState()
  assert.equal(state.toggle().visible, true)
  state.edit('続きの質問')
  assert.equal(state.toggle().visible, false)
  assert.equal(state.toggle().draft, '続きの質問')
})

test('empty input never sends', async () => {
  const state = new QuickAskState()
  state.toggle()
  state.edit('  \n ')
  let called = false
  const result = await state.submit(async () => { called = true })
  assert.equal(result.submitted, false)
  assert.equal(called, false)
})

test('successful and failed sends have truthful states', async () => {
  const state = new QuickAskState()
  state.toggle()
  state.edit('質問')
  const sent = await state.submit(async (text) => ({ id: text }))
  assert.equal(sent.state.status, 'sent')
  assert.equal(sent.state.draft, '')

  state.edit('もう一度')
  const failed = await state.submit(async () => { throw new Error('接続できません') })
  assert.equal(failed.state.status, 'error')
  assert.equal(failed.state.draft, 'もう一度')
  assert.equal(failed.state.error, '接続できません')
})
