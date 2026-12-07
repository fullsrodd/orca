// Orchimera host extension: the pop-out window's single structured chat, wrapped like the main pane's overlay slot.
import { Suspense, useMemo } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppMenuPaste } from '@/hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '@/hooks/app-commands/useAppMenuSelectionActions'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useTranslate } from '@/i18n/use-translate'
import type { ChatPopoutTarget } from '../../../../shared/chat-popout/chat-popout-target'
import { NativeChatComposerEditorOwner } from '../native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '../native-chat/pane/ownership/native-chat-view-memory'

const NativeChatView = lazy(() => import('../native-chat/NativeChatView'))

export function ChatPopoutRoot({ target }: { target: ChatPopoutTarget | null }): React.JSX.Element {
  const t = useTranslate()
  useAppMenuPaste()
  useAppMenuSelectionActions()
  const runtimeTarget = useMemo(
    () => (target ? structuredAgentSessionTargetForHost(target.owner) : null),
    [target]
  )
  const viewTab = useMemo(
    () =>
      target
        ? {
            tabId: target.tabId,
            worktreeId: target.worktreeId,
            conversation: `${target.owner}:${target.sessionId}`
          }
        : null,
    [target]
  )
  if (!target || !runtimeTarget || !viewTab) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('chatPopout.unavailable', 'This chat can no longer be opened here. Close this window.')}
      </div>
    )
  }
  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      data-chat-popout-session={target.sessionId}
    >
      <NativeChatViewTabContext value={viewTab}>
        <NativeChatPaneLifetime key={viewTab.conversation} isVisible>
          <NativeChatHostOutageOwner target={runtimeTarget}>
            <NativeChatComposerEditorOwner>
              <Suspense fallback={null}>
                <NativeChatView
                  mode="structured"
                  tabId={target.tabId}
                  sessionId={target.sessionId}
                  agent={target.agent}
                  isVisible
                  isFocusedGroup
                  target={runtimeTarget}
                />
              </Suspense>
            </NativeChatComposerEditorOwner>
          </NativeChatHostOutageOwner>
        </NativeChatPaneLifetime>
      </NativeChatViewTabContext>
    </div>
  )
}
