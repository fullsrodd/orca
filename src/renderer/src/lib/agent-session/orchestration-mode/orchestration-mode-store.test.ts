import { describe, expect, it } from 'vitest'
import {
  chooseOrchestrationMode,
  readOrchestrationMode,
  takeOrchestrationPrompt,
  TEAM_START_HEADER,
  TEAM_STOP_HEADER
} from './orchestration-mode-store'

describe('orchestration mode', () => {
  it('wraps only the next request once, and a switch back before it sends nothing', () => {
    chooseOrchestrationMode('a', 'team')
    const sent = takeOrchestrationPrompt('a', '見積書を作る')
    expect(sent.startsWith(`${TEAM_START_HEADER}\n`)).toBe(true)
    expect(sent.endsWith('今回の依頼：\n見積書を作る')).toBe(true)
    expect(takeOrchestrationPrompt('a', '次')).toBe('次')
    chooseOrchestrationMode('a', 'solo')
    expect(takeOrchestrationPrompt('a', '戻す').startsWith(`${TEAM_STOP_HEADER}\n`)).toBe(true)
    chooseOrchestrationMode('b', 'team')
    chooseOrchestrationMode('b', 'solo')
    expect(readOrchestrationMode('b')).toEqual({ mode: 'solo', pending: null })
    expect(takeOrchestrationPrompt('b', 'x')).toBe('x')
  })
})
