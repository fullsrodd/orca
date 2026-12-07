// Orchimera host extension entry: a separate window with its own React root and store, sharing preload/window.api.
import './assets/main.css'

import { StrictMode, useEffect, useMemo } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ChatPopoutRoot } from './components/chat-popout/ChatPopoutRoot'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { ConfirmationDialogProvider } from './components/dismiss/confirmation/confirmation-dialog'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { I18nProvider } from './i18n/I18nProvider'
import { useTranslate } from './i18n/use-translate'
import { useAppStore } from './store/index'
import { installOsFileDropCancellationGuard } from './lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { chatPopoutTargetFromQuery } from '../../shared/chat-popout/chat-popout-target'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)

let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // Async hydration below remains available if the startup read fails.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)

function ChatPopoutSettingsSync(): null {
  const settings = useAppStore((state) => state.settings)
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()
  useEffect(() => {
    let disposed = false
    const offKeybindingsChanged = window.api.keybindings?.onChanged((snapshot) =>
      useAppStore.getState().setKeybindingSnapshot(snapshot)
    )
    void useAppStore.getState().fetchKeybindings()
    const offChanged = window.api.settings.onChanged((updates) => {
      const current = useAppStore.getState().settings
      if (current && !disposed) {
        useAppStore.setState({ settings: { ...current, ...updates } })
      }
    })
    void window.api.settings
      .get()
      .then((next) => {
        if (!disposed) {
          useAppStore.setState({ settings: next })
        }
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      offChanged()
      offKeybindingsChanged?.()
    }
  }, [])
  useEffect(() => {
    document.documentElement.style.setProperty(
      '--app-font-family',
      buildAppFontFamily(settings?.appFontFamily)
    )
  }, [settings?.appFontFamily])
  return null
}

function ChatPopoutApp(): React.JSX.Element {
  const t = useTranslate()
  const target = useMemo(() => chatPopoutTargetFromQuery(window.location.search), [])
  useEffect(() => {
    document.title = target?.title || 'Orca Chat'
  }, [target])
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="chat-popout.root"
      surface="app-root"
      title={t('chatPopout.errorTitle', 'This chat window hit an error.')}
      description={t(
        'chatPopout.errorDescription',
        'Close and reopen the chat window to try again.'
      )}
    >
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <div className="app-layout h-screen">
            <ChatPopoutRoot target={target} />
          </div>
        </ConfirmationDialogProvider>
        <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
      </TooltipProvider>
    </RecoverableRenderErrorBoundary>
  )
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Chat pop-out root element not found.')
}
getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <ChatPopoutSettingsSync />
      <ChatPopoutApp />
    </I18nProvider>
  </StrictMode>
)
