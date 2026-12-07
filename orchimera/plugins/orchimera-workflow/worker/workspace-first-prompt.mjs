const MAX_PENDING_AGE_MS = 5 * 60 * 1_000

function normalized(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function createFirstPromptTracker({ now = Date.now } = {}) {
  const pendingCreates = []
  const promptByWorkspace = new Map()
  const workspaceByTerminal = new Map()

  function prune() {
    const cutoff = now() - MAX_PENDING_AGE_MS
    while (pendingCreates[0]?.createdAt < cutoff) {
      pendingCreates.shift()
    }
  }

  return {
    beforeCreate(event) {
      const name = normalized(event.name)
      if (event.kind === 'worktree' && name) {
        prune()
        pendingCreates.push({ projectId: event.projectId, name, createdAt: now() })
      }
    },

    afterCreate(event) {
      if (event.kind !== 'worktree') {
        return
      }
      prune()
      // The after hook omits project/name, so overlapping creates cannot be paired without guessing.
      if (pendingCreates.length !== 1) {
        pendingCreates.length = 0
        return
      }
      const pending = pendingCreates.shift()
      if (pending?.name) {
        promptByWorkspace.set(event.workspaceId, pending.name)
      }
    },

    beforeLaunch(event) {
      if (event.workspaceId && event.terminalId && promptByWorkspace.has(event.workspaceId)) {
        workspaceByTerminal.set(event.terminalId, event.workspaceId)
      }
    },

    beforePrompt(event) {
      if (event.inputKind !== 'launch') {
        return null
      }
      const workspaceId = workspaceByTerminal.get(event.terminalId)
      if (!workspaceId) {
        return null
      }
      workspaceByTerminal.delete(event.terminalId)
      const mirrored = promptByWorkspace.get(workspaceId)
      promptByWorkspace.delete(workspaceId)
      if (!mirrored || normalized(event.prompt)) {
        return null
      }
      return mirrored
    }
  }
}
