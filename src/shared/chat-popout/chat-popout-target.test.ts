import { describe, expect, it } from 'vitest'
import {
  chatPopoutQuery,
  chatPopoutTargetFromQuery,
  parseChatPopoutTarget
} from './chat-popout-target'

const target = {
  tabId: 'structured-agent-session-f5647b78-d2f9-441c-8cd4-f43e780c73fd',
  worktreeId: 'b7b4244c::/Users/someone/リポジトリ/feat a',
  sessionId: 'f5647b78-d2f9-441c-8cd4-f43e780c73fd',
  agent: 'claude',
  owner: 'ssh:box.local',
  title: 'ホーム'
}

describe('chat pop-out target', () => {
  it('survives the window URL round trip and refuses ids a renderer could abuse', () => {
    expect(chatPopoutTargetFromQuery(`?${chatPopoutQuery(target)}`)).toEqual(target)
    expect(parseChatPopoutTarget({ ...target, sessionId: '../../etc' })).toBeNull()
    expect(parseChatPopoutTarget({ ...target, tabId: 'a b' })).toBeNull()
    expect(parseChatPopoutTarget({ ...target, worktreeId: 'x\nInjected' })).toBeNull()
    expect(parseChatPopoutTarget({ ...target, owner: '' })).toBeNull()
    expect(parseChatPopoutTarget({ ...target, agent: 7 })).toBeNull()
    expect(parseChatPopoutTarget({ ...target, title: 'a\u0007b' })?.title).toBe('a b')
    expect(parseChatPopoutTarget(null)).toBeNull()
  })

  it('keeps every conversation in a workspace window through its URL', () => {
    const terminal = {
      mode: 'terminal' as const,
      tabId: 'terminal-tab',
      worktreeId: target.worktreeId,
      sessionId: 'terminal-session',
      agent: 'claude',
      paneKey: 'terminal-tab:leaf-1',
      ptyId: 'pty-local',
      transcriptPath: '/tmp/transcript.jsonl',
      title: '端末の会話'
    }
    const workspace = {
      kind: 'workspace' as const,
      workspaceId: target.worktreeId,
      title: '請求書対応',
      sessions: [
        target,
        { ...target, tabId: 'tab-codex', sessionId: 'session-codex', agent: 'codex' },
        terminal
      ]
    }
    expect(chatPopoutTargetFromQuery(`?${chatPopoutQuery(workspace)}`)).toEqual(workspace)
    expect(
      parseChatPopoutTarget({ ...workspace, sessions: [{ ...target, sessionId: '../bad' }] })
    ).toBeNull()
    expect(chatPopoutTargetFromQuery(`?${chatPopoutQuery(terminal)}`)).toEqual(terminal)
    expect(parseChatPopoutTarget({ ...terminal, paneKey: '' })).toBeNull()
  })
})
