// Orchimera host extension: the pop-out window's single structured chat, wrapped like the main pane's overlay slot.
import { Suspense, useMemo, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppMenuPaste } from '@/hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '@/hooks/app-commands/useAppMenuSelectionActions'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useTranslate } from '@/i18n/use-translate'
import type { ChatPopoutTarget } from '../../../../shared/chat-popout/chat-popout-target'
import { chatPopoutSessionKey } from '../../../../shared/chat-popout/chat-popout-target'
import { NativeChatComposerEditorOwner } from '../native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '../native-chat/pane/ownership/native-chat-view-memory'
import { NativeChatPaneFileDropSurface } from '../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { NativeChatTabTranscriptScope } from '../native-chat/native-chat-transcript-scope'
import { NativeChatResolvedView } from '../native-chat/NativeChatResolvedView'

const NativeChatView = lazy(() => import('../native-chat/NativeChatView'))

export function ChatPopoutRoot({ target }: { target: ChatPopoutTarget | null }): React.JSX.Element {
  const t = useTranslate()
  useAppMenuPaste()
  useAppMenuSelectionActions()
  const sessions = target ? (target.kind === 'workspace' ? target.sessions : [target]) : []
  const [selectedSessionKey, setSelectedSessionKey] = useState<string | null>(null)
  const active =
    sessions.find((session) => chatPopoutSessionKey(session) === selectedSessionKey) ?? sessions[0]
  const runtimeTarget = useMemo(
    () =>
      active && active.mode !== 'terminal'
        ? structuredAgentSessionTargetForHost(active.owner)
        : null,
    [active]
  )
  const viewTab = useMemo(
    () =>
      active
        ? {
            tabId: active.tabId,
            worktreeId: active.worktreeId,
            conversation: chatPopoutSessionKey(active)
          }
        : null,
    [active]
  )
  if (!active || !viewTab || (active.mode !== 'terminal' && !runtimeTarget)) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('chatPopout.unavailable', 'This chat can no longer be opened here. Close this window.')}
      </div>
    )
  }
  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      data-chat-popout-session={active.sessionId}
    >
      {target?.kind === 'workspace' ? (
        <div className="flex min-h-10 shrink-0 items-end gap-1 overflow-x-auto border-b border-border px-2 pt-1">
          {sessions.map((session) => (
            <button
              key={chatPopoutSessionKey(session)}
              type="button"
              className={
                chatPopoutSessionKey(session) === chatPopoutSessionKey(active)
                  ? 'max-w-56 truncate rounded-t-md bg-accent px-3 py-2 text-xs font-medium text-accent-foreground'
                  : 'max-w-56 truncate rounded-t-md px-3 py-2 text-xs text-muted-foreground hover:bg-accent/60'
              }
              onClick={() => setSelectedSessionKey(chatPopoutSessionKey(session))}
            >
              {session.title || session.agent}
            </button>
          ))}
        </div>
      ) : null}
      {active.mode === 'terminal' ? (
        <NativeChatViewTabContext value={viewTab}>
          <NativeChatPaneLifetime key={viewTab.conversation} isVisible>
            <NativeChatComposerEditorOwner>
              <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
                <NativeChatTabTranscriptScope
                  sessionId={active.sessionId}
                  tabId={active.tabId}
                  isVisible
                >
                  <NativeChatResolvedView
                    paneKey={active.paneKey}
                    agent={active.agent}
                    sessionId={active.sessionId}
                    transcriptPath={active.transcriptPath ?? null}
                    isVisible
                    isFocusedGroup
                    targetPtyId={active.ptyId}
                    terminalTabId={active.tabId}
                    runtimeEnvironmentId={active.runtimeEnvironmentId ?? null}
                    ownsTabWideLaunchDraft={false}
                  />
                </NativeChatTabTranscriptScope>
              </NativeChatPaneFileDropSurface>
            </NativeChatComposerEditorOwner>
          </NativeChatPaneLifetime>
        </NativeChatViewTabContext>
      ) : (
        <NativeChatViewTabContext value={viewTab}>
          <NativeChatPaneLifetime key={viewTab.conversation} isVisible>
            <NativeChatHostOutageOwner target={runtimeTarget!}>
              <NativeChatComposerEditorOwner>
                <Suspense fallback={null}>
                  <NativeChatView
                    mode="structured"
                    tabId={active.tabId}
                    sessionId={active.sessionId}
                    agent={active.agent}
                    isVisible
                    isFocusedGroup
                    target={runtimeTarget!}
                  />
                </Suspense>
              </NativeChatComposerEditorOwner>
            </NativeChatHostOutageOwner>
          </NativeChatPaneLifetime>
        </NativeChatViewTabContext>
      )}
    </div>
  )
}
