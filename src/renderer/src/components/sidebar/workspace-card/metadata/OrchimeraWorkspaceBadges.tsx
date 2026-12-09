import { Network } from 'lucide-react'
import { useAppStore } from '@/store'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { Bot } from '../../../../../../shared/bot-types'
import { MetaIconBadge } from './WorktreeCardMetadataControls'
import { useOrchimeraLedgerWorkspace } from './use-orchimera-ledger-workspaces'
import { useTranslate } from '@/i18n/use-translate'

const STATE: Record<string, string> = {
  proposed: '提案',
  open: '未着手',
  active: '進行中',
  waiting: '待ち',
  done: '完了',
  cancelled: '中止',
  rejected: '却下'
}

export function OrchimeraWorkspaceBadges({
  instanceId,
  bot
}: {
  instanceId?: string
  bot?: Bot | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const bound = useOrchimeraLedgerWorkspace(instanceId)
  const panels = usePluginPanels()
  const ledgerPanel = panels.find(
    (panel) => panel.id === 'ledger' && panel.pluginKey.includes('orchimera-taskgod')
  )
  if (!bound.length && !bot?.orchimeraEmployee) {
    return null
  }
  const asks = bound.reduce((count, row) => count + row.openAsks, 0)
  const label = [
    ...bound.map((row) => `台帳: ${row.title}（${STATE[row.state] ?? row.state}）`),
    ...(asks ? [`本人への確認 ${asks}件`] : [])
  ].join('\n')
  return (
    <>
      {bound.length ? (
        <button
          type="button"
          className="contents"
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation()
            if (!ledgerPanel) {
              return
            }
            const store = useAppStore.getState()
            store.setRightSidebarTab(ledgerPanel.tabKey)
            store.setRightSidebarOpen(true)
          }}
        >
          <MetaIconBadge label={label}>
            <Network className={asks ? 'text-status-warning' : 'text-muted-foreground'} />
          </MetaIconBadge>
        </button>
      ) : null}
      {bot?.orchimeraEmployee ? (
        <span
          className="rounded-sm bg-accent px-1 text-[9px] font-medium text-accent-foreground"
          title={`${bot.name}${t('orchimera.employees.titleSuffix', '（AI社員）')}`}
        >
          {t('orchimera.employees.badge', 'AI社員')}
        </span>
      ) : null}
    </>
  )
}
