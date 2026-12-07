/** A page's agent pause and handback state, as the host reports it. */
export type MobileBrowserAutomationControlState = {
  browserPageId: string
  phase: 'available' | 'pausing' | 'paused'
  handoff?: { reason: string; requestedAt: number }
  agentRecentlyActive?: boolean
}

/**
 * What the banner above a hosted browser page says. The page is always the person's live view:
 * this only describes whether the agent is running or waiting, never who owns the screen.
 */
export type MobileBrowserHandoffBanner =
  | { kind: 'hidden' }
  | { kind: 'handoff'; reason: string; title: string; hint: string; action: 'resume' }
  | { kind: 'paused'; title: string; hint: string; action: 'resume' }
  | { kind: 'pausing'; title: string; reason: string | null }
  | { kind: 'agent-active'; title: string; action: 'pause' }

export const HANDOFF_BANNER_COPY = {
  handoffTitle: 'AIからのお願い',
  handoffHint:
    'このまま画面を操作できます。終わったら「AIに続けさせる」を押すか、会話でAIに頼んでください。',
  pausedTitle: 'AIは止まっています',
  pausedHint: 'このまま画面を操作できます。終わったら「AIに続けさせる」を押してください。',
  pausingTitle: 'AIの操作を止めています…',
  agentActiveTitle: 'AIが操作中',
  resume: 'AIに続けさせる',
  pause: 'AIを止める',
  resumed: 'AIに続きを依頼しました',
  paused: 'AIを止めました',
  failed: 'AIの状態を切り替えられませんでした。もう一度お試しください。'
} as const

export function mobileBrowserHandoffBanner(
  state: MobileBrowserAutomationControlState | null
): MobileBrowserHandoffBanner {
  if (!state) {
    return { kind: 'hidden' }
  }
  if (state.phase === 'pausing') {
    return {
      kind: 'pausing',
      title: HANDOFF_BANNER_COPY.pausingTitle,
      reason: state.handoff?.reason ?? null
    }
  }
  if (state.phase === 'paused') {
    return state.handoff
      ? {
          kind: 'handoff',
          reason: state.handoff.reason,
          title: HANDOFF_BANNER_COPY.handoffTitle,
          hint: HANDOFF_BANNER_COPY.handoffHint,
          action: 'resume'
        }
      : {
          kind: 'paused',
          title: HANDOFF_BANNER_COPY.pausedTitle,
          hint: HANDOFF_BANNER_COPY.pausedHint,
          action: 'resume'
        }
  }
  // Absent means the host does not say, which must not invite a stop that has nothing to stop.
  return state.agentRecentlyActive === true
    ? { kind: 'agent-active', title: HANDOFF_BANNER_COPY.agentActiveTitle, action: 'pause' }
    : { kind: 'hidden' }
}
