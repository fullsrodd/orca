import { useState } from 'react'
import { BriefcaseBusiness, Plus } from 'lucide-react'
import { LazyNewBotDialog } from '@/components/bots/lazy-bot-dialogs'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from './sidebar-nav-controls'
import { useTranslate } from '@/i18n/use-translate'

type EmployeeDraft = {
  name: string
  role: string
  project: string
  purpose: string
}

const EMPTY_DRAFT: EmployeeDraft = { name: '', role: '', project: '', purpose: '' }

export function OrchimeraAiEmployeesSidebarEntry(): React.JSX.Element {
  const t = useTranslate()
  const employees = useBots().filter((bot) => bot.orchimeraEmployee)
  const [panelOpen, setPanelOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [draft, setDraft] = useState<EmployeeDraft>(EMPTY_DRAFT)

  const beginCreate = (): void => {
    if (!draft.name.trim() || !draft.role.trim() || !draft.purpose.trim()) {
      return
    }
    setPanelOpen(false)
    setCreateOpen(true)
  }

  return (
    <>
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight text-worktree-sidebar-foreground/60 transition-colors hover:bg-worktree-sidebar-foreground/8"
        onClick={() => setPanelOpen(true)}
      >
        <BriefcaseBusiness
          className={`size-4 shrink-0 ${SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME}`}
          strokeWidth={1.75}
        />
        <span className="flex-1">{t('orchimera.employees.label', 'AI社員')}</span>
        {employees.length ? (
          <span className="text-[11px] tabular-nums">{employees.length}</span>
        ) : null}
      </button>

      <Dialog open={panelOpen} onOpenChange={setPanelOpen}>
        <DialogContent size="list">
          <DialogHeader>
            <DialogTitle>{t('orchimera.employees.title', 'AI社員')}</DialogTitle>
            <DialogDescription>
              {t(
                'orchimera.employees.description',
                '純正Botsとして働き、役割と担当プロジェクトを引き継ぎます。'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="scrollbar-sleek max-h-48 space-y-1 overflow-y-auto">
            {employees.length ? (
              employees.map((bot) => (
                <button
                  key={`${bot.hostId}:${bot.id}`}
                  type="button"
                  className="flex w-full items-center gap-3 rounded-md border border-border px-3 py-2 text-left hover:bg-muted/60"
                  onClick={() => void openBotHomeTab(bot)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{bot.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {bot.orchimeraEmployee?.role}
                      {bot.orchimeraEmployee?.project ? ` · ${bot.orchimeraEmployee.project}` : ''}
                    </span>
                  </span>
                </button>
              ))
            ) : (
              <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                {t('orchimera.employees.empty', 'AI社員はまだいません')}
              </p>
            )}
          </div>
          <div className="space-y-3 border-t border-border pt-4">
            <div className="grid grid-cols-2 gap-3">
              <Input
                aria-label={t('orchimera.employees.nameLabel', 'AI社員名')}
                placeholder={t('orchimera.employees.namePlaceholder', '名前')}
                value={draft.name}
                onChange={(event) => setDraft((value) => ({ ...value, name: event.target.value }))}
              />
              <Input
                aria-label={t('orchimera.employees.roleLabel', '役割')}
                placeholder={t('orchimera.employees.rolePlaceholder', '役割')}
                value={draft.role}
                onChange={(event) => setDraft((value) => ({ ...value, role: event.target.value }))}
              />
            </div>
            <Input
              aria-label={t('orchimera.employees.projectLabel', '担当プロジェクト')}
              placeholder={t('orchimera.employees.projectPlaceholder', '担当プロジェクト（任意）')}
              value={draft.project}
              onChange={(event) => setDraft((value) => ({ ...value, project: event.target.value }))}
            />
            <Textarea
              aria-label={t('orchimera.employees.purposeLabel', '仕事内容')}
              placeholder={t(
                'orchimera.employees.purposePlaceholder',
                '担当する仕事と、どう動いてほしいか'
              )}
              value={draft.purpose}
              onChange={(event) => setDraft((value) => ({ ...value, purpose: event.target.value }))}
              maxLength={1000}
            />
          </div>
          <DialogFooter>
            <Button
              onClick={beginCreate}
              disabled={!draft.name.trim() || !draft.role.trim() || !draft.purpose.trim()}
            >
              <Plus className="size-4" />
              {t('orchimera.employees.create', '純正Botとして作成')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {createOpen ? (
        <LazyNewBotDialog
          open
          initialName={draft.name.trim()}
          initialPurpose={draft.purpose.trim()}
          orchimeraEmployee={{ role: draft.role.trim(), project: draft.project.trim() }}
          onOpenChange={(open, made) => {
            setCreateOpen(open)
            if (made) {
              setDraft(EMPTY_DRAFT)
            }
            if (!open && !made) {
              setPanelOpen(true)
            }
          }}
        />
      ) : null}
    </>
  )
}
