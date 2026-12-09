import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { useAppStore } from '@/store'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from './sidebar-nav-controls'
import { useTranslate } from '@/i18n/use-translate'

const REFRESH_MS = 15_000

export function OrchimeraRequestsSidebarEntry(): React.JSX.Element | null {
  const t = useTranslate()
  const panels = usePluginPanels()
  const panel = panels.find(
    (candidate) => candidate.id === 'requests' && candidate.pluginKey.includes('orchimera-browser')
  )
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!panel) {
      return
    }
    let active = true
    const read = (): void => {
      void window.api.orchimera
        ?.pluginRequest({ plugin: 'orchimera-browser', name: 'requests.read' })
        .then((response) => {
          if (!active) {
            return
          }
          const items =
            response && typeof response === 'object' && 'items' in response ? response.items : null
          setCount(Array.isArray(items) ? items.length : 0)
        })
        .catch(() => {})
    }
    read()
    const timer = setInterval(read, REFRESH_MS)
    const visible = (): void => {
      if (document.visibilityState === 'visible') {
        read()
      }
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [panel])
  if (!panel) {
    return null
  }
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight text-worktree-sidebar-foreground/60 transition-colors hover:bg-worktree-sidebar-foreground/8"
      onClick={() => {
        const store = useAppStore.getState()
        store.setRightSidebarTab(panel.tabKey)
        store.setRightSidebarOpen(true)
      }}
    >
      <Bell
        className={`size-4 shrink-0 ${SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME}`}
        strokeWidth={1.75}
      />
      <span className="flex-1">{t('orchimera.requests.label', 'お願い')}</span>
      {count ? (
        <span className="min-w-5 rounded-full bg-status-warning px-1.5 text-center text-[10px] font-semibold text-status-warning-foreground">
          {count}
        </span>
      ) : null}
    </button>
  )
}
