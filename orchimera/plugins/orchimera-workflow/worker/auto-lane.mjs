// The board's automatic lanes: an agent starting work moves its workspace to in-progress, finishing
// moves it to in-review. Only transitions act, so a lane the person picks holds until the next one;
// a completed workspace is never moved. Port of Orchimera's SBR-03.
const WORKING = new Set(['working'])
const FINISHED = new Set(['done'])

/** The lane a transition asks for, or null when the workspace stays where it is. */
export function laneFor(previous, next, currentLane) {
  if (currentLane === 'completed' || previous === next) {
    return null
  }
  if (WORKING.has(next) && currentLane !== 'in-progress') {
    return 'in-progress'
  }
  if (FINISHED.has(next) && WORKING.has(previous) && currentLane !== 'in-review') {
    return 'in-review'
  }
  return null
}

/** Subscribes to agent status; runOrca is the orca CLI. */
export function registerAutoLane(orca, runOrca) {
  const lastState = new Map()
  orca.events.on('agent.status.changed', async (event) => {
    // Structured chats have no terminal; their pane or session names them.
    const key = event.terminalId ?? event.paneKey ?? event.sessionId
    const workspaceId = event.workspaceId
    if (!key || !workspaceId) {
      return
    }
    const previous = lastState.get(key) ?? null
    lastState.set(key, event.state)
    const listed = await runOrca(['worktree', 'list']).catch(() => null)
    const row = listed?.worktrees?.find(
      (w) => w.id === workspaceId || (w.instanceId && workspaceId.endsWith(`:${w.instanceId}`))
    )
    const lane = row ? laneFor(previous, event.state, row.workspaceStatus ?? null) : null
    if (!lane) {
      return
    }
    await runOrca(['worktree', 'set', '--worktree', `id:${row.id}`, '--workspace-status', lane]).catch((error) =>
      orca.log(`auto lane ${lane} failed: ${error.message}`)
    )
  })
}
