import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))

import { renamedCodexRollout } from './chat-move'

describe('renamedCodexRollout', () => {
  it('gives the copy a new thread id and the destination cwd, leaving the turns as they were', () => {
    const turn =
      '{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"cwd stays /a"}]}}'
    const text = [
      '{"type":"session_meta","payload":{"id":"old-id","cwd":"/a","cli_version":"0.162.1"}}',
      '{"type":"turn_context","payload":{"cwd":"/a","model":"gpt"}}',
      turn,
      ''
    ].join('\n')
    const [meta, context, item, tail] = renamedCodexRollout(text, 'new-id', '/b').split('\n')
    expect(JSON.parse(meta)).toEqual({
      type: 'session_meta',
      payload: { id: 'new-id', cwd: '/b', cli_version: '0.162.1' }
    })
    expect(JSON.parse(context).payload).toEqual({ cwd: '/b', model: 'gpt' })
    expect(item).toBe(turn)
    expect(tail).toBe('')
  })
})
