import * as z from 'zod'
import {
  getPersistedWorkspaceCleanupActivityAt,
  getWorkspaceCleanupInactivityReasons,
  type WorkspaceCleanupReason
} from '../../../src/shared/workspace-cleanup/workspace-cleanup'
import { salvagedOptional } from '../../../src/shared/validation/zod-salvage'

const catalogRowSchema = z.looseObject({
  worktreeId: z.string(),
  workspaceKind: salvagedOptional('workspaceKind', z.string()),
  repo: salvagedOptional('repo', z.string()),
  branch: salvagedOptional('branch', z.string()),
  displayName: salvagedOptional('displayName', z.string()),
  isArchived: salvagedOptional('isArchived', z.boolean()),
  isMainWorktree: salvagedOptional('isMainWorktree', z.boolean()),
  isPinned: salvagedOptional('isPinned', z.boolean()),
  isActive: salvagedOptional('isActive', z.boolean()),
  liveTerminalCount: salvagedOptional('liveTerminalCount', z.number()),
  hasAttachedPty: salvagedOptional('hasAttachedPty', z.boolean()),
  lastActivityAt: salvagedOptional('lastActivityAt', z.number()),
  createdAt: salvagedOptional('createdAt', z.number())
})

export type MobileWorkspaceCleanupCandidate = {
  worktreeId: string
  repo: string
  branch: string
  displayName: string
  lastActivityAt: number
  reasons: WorkspaceCleanupReason[]
}

/** Every worktree the phone may offer to delete, oldest first. `reasons` carries the desktop's
 *  suggestion rule (archived and idle a week, or idle a month); the main worktree, pinned ones and
 *  ones with a terminal open are never listed. */
export function selectMobileWorkspaceCleanupCandidates(
  rows: readonly unknown[],
  now: number
): MobileWorkspaceCleanupCandidate[] {
  const candidates: MobileWorkspaceCleanupCandidate[] = []
  for (const raw of rows) {
    const parsed = catalogRowSchema.safeParse(raw)
    if (!parsed.success) {
      continue
    }
    const row = parsed.data
    if (
      row.workspaceKind === 'folder-workspace' ||
      row.isMainWorktree !== false ||
      row.isPinned === true ||
      row.isActive === true ||
      (row.liveTerminalCount ?? 0) > 0 ||
      row.hasAttachedPty === true
    ) {
      continue
    }
    const lastActivityAt = getPersistedWorkspaceCleanupActivityAt({
      lastActivityAt: row.lastActivityAt ?? 0,
      createdAt: row.createdAt
    })
    // Why: 0 means Orca never observed it, which is not evidence of age.
    const reasons =
      lastActivityAt === 0
        ? []
        : getWorkspaceCleanupInactivityReasons(
            { isArchived: row.isArchived === true, lastActivityAt },
            now
          )
    candidates.push({
      worktreeId: row.worktreeId,
      repo: row.repo ?? '',
      branch: row.branch ?? '',
      displayName: row.displayName || row.branch || row.worktreeId,
      lastActivityAt,
      reasons
    })
  }
  return candidates.sort((a, b) => a.lastActivityAt - b.lastActivityAt)
}
