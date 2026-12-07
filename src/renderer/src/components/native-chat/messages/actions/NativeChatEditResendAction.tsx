import { createContext, useContext } from 'react'
import { Pencil } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** A terminal chat cannot rewind its CLI; a sent prompt returns to the composer to edit and send again. */
export const NativeChatEditResendContext = createContext<((text: string) => void) | undefined>(
  undefined
)

export function NativeChatEditResendAction({ text }: { text: string }): React.JSX.Element | null {
  const t = useTranslate()
  const editResend = useContext(NativeChatEditResendContext)
  if (!editResend || !text) {
    return null
  }
  const label = t('components.native-chat.editResend', 'Edit and send again')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={label}
          onClick={() => editResend(text)}
        >
          <Pencil className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
