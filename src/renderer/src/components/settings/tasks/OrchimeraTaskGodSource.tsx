import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type Status = { ok: boolean; api?: string; web?: string; error?: string }

function readStatus(value: unknown): Status | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('status' in value) ||
    !value.status ||
    typeof value.status !== 'object' ||
    !('ok' in value.status) ||
    typeof value.status.ok !== 'boolean'
  ) {
    return null
  }
  return {
    ok: value.status.ok,
    ...('api' in value.status && typeof value.status.api === 'string'
      ? { api: value.status.api }
      : {}),
    ...('web' in value.status && typeof value.status.web === 'string'
      ? { web: value.status.web }
      : {}),
    ...('error' in value.status && typeof value.status.error === 'string'
      ? { error: value.status.error }
      : {})
  }
}

export function OrchimeraTaskGodSource(): React.JSX.Element {
  const t = useTranslate()
  const [api, setApi] = useState('')
  const [web, setWeb] = useState('https://taskgod.vercel.app')
  const [token, setToken] = useState('')
  const [status, setStatus] = useState<Status | null>(null)
  const [saving, setSaving] = useState(false)
  const read = (): void => {
    void window.api.orchimera
      ?.pluginRequest({ plugin: 'orchimera-taskgod', name: 'ledger.settings.read' })
      .then((response) => {
        const next = readStatus(response)
        setStatus(next)
        if (next?.api) {
          setApi(next.api)
        }
        if (next?.web) {
          setWeb(next.web)
        }
      })
      .catch((error) => setStatus({ ok: false, error: String(error) }))
  }
  useEffect(read, [])
  return (
    <div data-settings-row="" className="space-y-3 py-4">
      <div>
        <div className="text-sm font-medium">
          {t('orchimera.taskgod.title', 'TaskGod 共通台帳')}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'orchimera.taskgod.description',
            '仕事の全体一覧とワークスペースの紐づきに使う接続です。'
          )}
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          aria-label={t('orchimera.taskgod.apiLabel', 'TaskGod API')}
          value={api}
          onChange={(event) => setApi(event.target.value)}
          placeholder={t('orchimera.taskgod.apiPlaceholder', 'https://…/api')}
        />
        <Input
          aria-label={t('orchimera.taskgod.webLabel', 'TaskGod Web')}
          value={web}
          onChange={(event) => setWeb(event.target.value)}
          placeholder={t('orchimera.taskgod.webPlaceholder', 'https://taskgod.vercel.app')}
        />
      </div>
      <Input
        aria-label={t('orchimera.taskgod.tokenLabel', 'TaskGod 個人トークン')}
        type="password"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        placeholder={t('orchimera.taskgod.tokenPlaceholder', '変更しない場合は空欄')}
      />
      <div className="flex items-center justify-between gap-3">
        <span
          className={status?.ok ? 'text-xs text-status-success' : 'text-xs text-muted-foreground'}
        >
          {status?.ok
            ? t('orchimera.taskgod.connected', '接続済み')
            : (status?.error ?? t('orchimera.taskgod.unverified', '未確認'))}
        </span>
        <Button
          size="sm"
          disabled={saving || !api.trim()}
          onClick={() => {
            setSaving(true)
            void window.api.orchimera
              ?.pluginRequest({
                plugin: 'orchimera-taskgod',
                name: 'ledger.settings.save',
                input: { api, web, token }
              })
              .then((response) => {
                setStatus(readStatus(response))
                setToken('')
              })
              .catch((error) => setStatus({ ok: false, error: String(error) }))
              .finally(() => setSaving(false))
          }}
        >
          {saving
            ? t('orchimera.taskgod.checking', '確認中…')
            : t('orchimera.taskgod.saveAndCheck', '保存して接続確認')}
        </Button>
      </div>
    </div>
  )
}
