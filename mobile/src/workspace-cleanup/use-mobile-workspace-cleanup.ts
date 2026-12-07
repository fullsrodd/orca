import { useCallback, useEffect, useState } from 'react'
import { worktreeCatalogRead } from '../worktree/catalog/worktree-catalog-operations'
import { WORKTREE_PS_FULL_LIMIT } from '../worktree/catalog/worktree-catalog-snapshot-client'
import { gitStatusHostPayloadRead } from '../source-control/git/mobile-git-read-operations'
import { worktreeRemove } from '../host-screen/host-screen-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  selectMobileWorkspaceCleanupCandidates,
  type MobileWorkspaceCleanupCandidate
} from './mobile-workspace-cleanup-candidates'

/** null while unchecked; `error` when the host could not read the worktree's git state. */
export type MobileWorkspaceCleanupGit =
  | { kind: 'clean' }
  | { kind: 'dirty'; changeCount: number }
  | { kind: 'unpushed'; ahead: number }
  | { kind: 'error' }

export type MobileWorkspaceCleanupRow = MobileWorkspaceCleanupCandidate & {
  git: MobileWorkspaceCleanupGit | null
}

async function readGit(client: RpcClient, worktreeId: string): Promise<MobileWorkspaceCleanupGit> {
  try {
    const status = gitStatusHostPayloadRead.interpret(
      await gitStatusHostPayloadRead.request(client, { worktree: `id:${worktreeId}` })
    )
    if (status.entries.length > 0) {
      return { kind: 'dirty', changeCount: status.entries.length }
    }
    const ahead = status.upstreamStatus?.hasUpstream ? status.upstreamStatus.ahead : 0
    return ahead > 0 ? { kind: 'unpushed', ahead } : { kind: 'clean' }
  } catch {
    return { kind: 'error' }
  }
}

export function useMobileWorkspaceCleanup(client: RpcClient | null, connected: boolean) {
  const [rows, setRows] = useState<MobileWorkspaceCleanupRow[] | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [loadError, setLoadError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const [failures, setFailures] = useState<string[]>([])

  const load = useCallback(async () => {
    if (!client || !connected) {
      return
    }
    setLoadError(null)
    try {
      const catalog = worktreeCatalogRead.interpret(
        await worktreeCatalogRead.request(client, { limit: WORKTREE_PS_FULL_LIMIT })
      )
      if (!catalog.accepted) {
        setLoadError('ワークスペース一覧を読めませんでした')
        return
      }
      const candidates = selectMobileWorkspaceCleanupCandidates(
        catalog.value.worktrees ?? [],
        Date.now()
      )
      setRows(candidates.map((candidate) => ({ ...candidate, git: null })))
      setSelected(new Set())
      // Why sequential: one git status per worktree; a burst would queue behind the user's own work.
      for (const candidate of candidates) {
        const git = await readGit(client, candidate.worktreeId)
        setRows(
          (previous) =>
            previous?.map((row) =>
              row.worktreeId === candidate.worktreeId ? { ...row, git } : row
            ) ?? previous
        )
        // Why: like the desktop, only an old worktree with nothing to lose starts selected.
        if (git.kind === 'clean' && candidate.reasons.length > 0) {
          setSelected((previous) => new Set(previous).add(candidate.worktreeId))
        }
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    }
  }, [client, connected])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = useCallback((worktreeId: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (!next.delete(worktreeId)) {
        next.add(worktreeId)
      }
      return next
    })
  }, [])

  const removeSelected = useCallback(async () => {
    if (!client || !rows) {
      return
    }
    setRemoving(true)
    const failed: string[] = []
    for (const row of rows.filter((candidate) => selected.has(candidate.worktreeId))) {
      try {
        const reply = await worktreeRemove.request(client, {
          worktree: `id:${row.worktreeId}`,
          // Why: only a worktree the user chose despite its changes is force-removed.
          force: row.git?.kind !== 'clean'
        })
        if (!worktreeRemove.interpret(reply).accepted) {
          failed.push(row.displayName)
          continue
        }
        setRows((previous) => previous?.filter((r) => r.worktreeId !== row.worktreeId) ?? previous)
        setSelected((previous) => {
          const next = new Set(previous)
          next.delete(row.worktreeId)
          return next
        })
      } catch {
        failed.push(row.displayName)
      }
    }
    setFailures(failed)
    setRemoving(false)
  }, [client, rows, selected])

  return { rows, selected, loadError, removing, failures, load, toggle, removeSelected }
}
