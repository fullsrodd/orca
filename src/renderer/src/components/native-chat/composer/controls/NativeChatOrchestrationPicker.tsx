import { useSyncExternalStore } from 'react'
import { ChevronDown, User, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  chooseOrchestrationMode,
  readOrchestrationMode,
  subscribeOrchestrationMode
} from '@/lib/agent-session/orchestration-mode/orchestration-mode-store'
import { NativeChatSessionOptionChoiceBody } from '../../session/options/controls/NativeChatSessionOptionChoiceBody'

/** Solo or team for this chat; the switch rides on the next request. Workers show in the Worker Dock. */
export function NativeChatOrchestrationPicker({ scope }: { scope: string }): React.JSX.Element {
  const t = useTranslate()
  const entry = useSyncExternalStore(subscribeOrchestrationMode, () => readOrchestrationMode(scope))
  const Icon = entry.mode === 'team' ? Users : User
  const name =
    entry.mode === 'team'
      ? t('components.native-chat.team.team', 'Team')
      : t('components.native-chat.team.solo', 'Solo')
  const label = entry.pending
    ? t('components.native-chat.team.nextSend', '{{value0}} · next send', { value0: name })
    : name
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="min-w-0 shrink"
          data-testid="orchestration-mode-picker"
        >
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" collisionPadding={8} className="w-72">
        <DropdownMenuRadioGroup
          value={entry.mode}
          onValueChange={(value) =>
            chooseOrchestrationMode(scope, value === 'team' ? 'team' : 'solo')
          }
        >
          <DropdownMenuRadioItem value="solo">
            <NativeChatSessionOptionChoiceBody
              label={t('components.native-chat.team.solo', 'Solo')}
              description={t(
                'components.native-chat.team.soloDescription',
                'This chat splits work with its own subagents.'
              )}
            />
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="team">
            <NativeChatSessionOptionChoiceBody
              label={t('components.native-chat.team.team', 'Team')}
              description={t(
                'components.native-chat.team.teamDescription',
                'This chat leads and starts workers in their own worktrees.'
              )}
            />
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {entry.pending ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              {entry.pending === 'team'
                ? t(
                    'components.native-chat.team.pendingStart',
                    'Your next message hands this chat the coordinator role.'
                  )
                : t(
                    'components.native-chat.team.pendingStop',
                    'Your next message tells it to start no new workers and finish the running ones.'
                  )}
            </DropdownMenuLabel>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
