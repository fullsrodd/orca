import { describe, expect, it } from 'vitest'
import {
  CLAUDE_ORCHIMERA_SYSTEM_PROMPT_APPEND,
  withOrchimeraInstructions
} from './claude-orchimera-instructions'

describe('Orchimera standing instructions', () => {
  it('follow a bot’s own instructions and never replace them', () => {
    const bot = withOrchimeraInstructions({
      mcpServers: {},
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'SOUL' }
    })
    expect(bot.mcpServers).toEqual({})
    expect(bot.systemPrompt.append?.startsWith('SOUL\n\n')).toBe(true)
    expect(bot.systemPrompt.append?.endsWith(CLAUDE_ORCHIMERA_SYSTEM_PROMPT_APPEND)).toBe(true)
    expect(withOrchimeraInstructions({}).systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: CLAUDE_ORCHIMERA_SYSTEM_PROMPT_APPEND
    })
  })
})
