import React from 'react'
import { createPortal } from 'react-dom'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { PortalContainerContext } from '@/components/ui/portal-container-context'

/** Hosts the cleanup view as the in-window modal or inside its pop-out window. */
export function WorkspaceCleanupDialogSurface({
  open,
  popoutContainer,
  onClose,
  children
}: {
  open: boolean
  popoutContainer: HTMLElement | null
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  if (popoutContainer) {
    // Why: the root supplies Dialog context for the title without a modal or overlay.
    return createPortal(
      <PortalContainerContext value={popoutContainer}>
        <Dialog open modal={false}>
          {children}
        </Dialog>
      </PortalContainerContext>,
      popoutContainer
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(820px,90vh)] w-[calc(100vw-3rem)] max-w-[calc(100vw-3rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100vw-3rem)] xl:w-[980px] xl:max-w-[980px]"
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}
