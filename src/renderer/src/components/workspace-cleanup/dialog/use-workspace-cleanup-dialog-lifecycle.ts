import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { useWorkspaceCleanupPopoutWindow } from './use-workspace-cleanup-popout-window'
import {
  useWorkspaceCleanupRemoval,
  type WorkspaceCleanupRemovalController
} from '../removal/use-workspace-cleanup-removal'
import {
  getWorkspaceCleanupRunPhase,
  useWorkspaceCleanupRunStore
} from '../removal/run/workspace-cleanup-run-store'
import { WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA } from '../removal/run/workspace-cleanup-run-view'
import { useWorkspaceCleanupScanLifecycle } from '../scanning/use-workspace-cleanup-scan-lifecycle'

const WORKSPACE_CLEANUP_CLOSE_LINGER_MS = 300

export type WorkspaceCleanupDialogLifecycle = {
  open: boolean
  mountedContent: boolean
  loading: boolean
  closeModal: () => void
  /** Where the view is drawn: the in-window modal, or the separate window's mount point. */
  surface: { open: boolean; popoutContainer: HTMLElement | null; onClose: () => void }
  /** Present while the view is the in-window modal: moves it to its own window. */
  onPopOut: (() => void) | undefined
  /** Host-qualified row identities, not worktree ids (STA-4343). */
  selectedIds: Set<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  removal: WorkspaceCleanupRemovalController
  startWorkspaceCleanupScan: (options?: { notifyWhenReady?: boolean }) => void
}

/** Keeps scan/removal ownership mounted while the closed dialog drops its projection tree. */
export function useWorkspaceCleanupDialogLifecycle(): WorkspaceCleanupDialogLifecycle {
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const loading = useAppStore((s) => s.workspaceCleanupLoading)
  const modalRequested = activeModal === 'workspace-cleanup'
  const popout = useWorkspaceCleanupPopoutWindow()
  const popoutOpen = popout.container !== null
  // The pop-out keeps the view open, so scans, selection and removal continue across the move.
  const open = modalRequested || popoutOpen
  const { closePopout, focusPopout, openPopout: openPopoutWindow } = popout
  const closeModal = useCallback(() => {
    if (popoutOpen) {
      closePopout()
      return
    }
    closeStoreModal()
  }, [closePopout, closeStoreModal, popoutOpen])
  const openPopout = useCallback((): void => {
    if (!openPopoutWindow()) {
      toast.error(
        translate(
          'components.workspace.cleanup.browse.openInWindowFailed',
          'Could not open a separate window'
        )
      )
      return
    }
    closeStoreModal()
  }, [closeStoreModal, openPopoutWindow])
  useEffect(() => {
    if (modalRequested && popoutOpen) {
      // Never show the modal and the window at once; reuse the open window.
      closeStoreModal()
      focusPopout()
    }
  }, [closeStoreModal, focusPopout, modalRequested, popoutOpen])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())

  const deselectRemovedIdentities = useCallback((removedIdentities: readonly string[]) => {
    if (removedIdentities.length === 0) {
      return
    }
    setSelectedIds((current) => {
      const next = new Set(current)
      for (const identity of removedIdentities) {
        next.delete(identity)
      }
      return next
    })
  }, [])
  const removal = useWorkspaceCleanupRemoval({
    onDeselect: deselectRemovedIdentities,
    closeModal
  })
  const { removalInFlightRef, resetForReopen, resetRowFailures } = removal

  const onFreshOpen = useCallback(() => {
    // Reopening preserves in-flight batch progress but must drop stale agent-stop confirmation.
    resetForReopen()
    // A finished run stays until dismissed, but only the card's Show reopens it; a fresh open starts clean.
    const { run, dismissRun } = useWorkspaceCleanupRunStore.getState()
    if (
      run &&
      getWorkspaceCleanupRunPhase(run) === 'finished' &&
      useAppStore.getState().modalData[WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA.key] !==
        WORKSPACE_CLEANUP_RUN_VIEW_MODAL_DATA.value
    ) {
      dismissRun()
    }
    if (!removalInFlightRef.current) {
      setSelectedIds(new Set())
    }
  }, [removalInFlightRef, resetForReopen])

  const { startWorkspaceCleanupScan } = useWorkspaceCleanupScanLifecycle({
    open,
    loading,
    removalInFlight: removal.removalInFlight,
    removalInFlightRef,
    resetRowFailures,
    onFreshOpen
  })
  const [mountedContent, setMountedContent] = useState(open)
  useEffect(() => {
    if (open) {
      setMountedContent(true)
      return
    }
    const timer = window.setTimeout(
      () => setMountedContent(false),
      WORKSPACE_CLEANUP_CLOSE_LINGER_MS
    )
    return () => window.clearTimeout(timer)
  }, [open])

  return {
    open,
    mountedContent,
    loading,
    closeModal,
    surface: { open, popoutContainer: popout.container, onClose: closeModal },
    onPopOut: popout.container ? undefined : openPopout,
    selectedIds,
    setSelectedIds,
    removal,
    startWorkspaceCleanupScan
  }
}
