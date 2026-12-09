import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type Profile = { profileKey: string; name: string; extensionVersion?: string }
type Lendable = { profileKey: string; tab: number; title?: string; url?: string }
type Snapshot = { connected: boolean; profiles: Profile[]; lendable: Lendable[] }

function isProfile(value: unknown): value is Profile {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'profileKey' in value &&
    typeof value.profileKey === 'string' &&
    'name' in value &&
    typeof value.name === 'string'
  )
}

function isLendable(value: unknown): value is Lendable {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'profileKey' in value &&
    typeof value.profileKey === 'string' &&
    'tab' in value &&
    typeof value.tab === 'number'
  )
}

function parseSnapshot(value: unknown): Snapshot {
  if (!value || typeof value !== 'object') {
    return { connected: false, profiles: [], lendable: [] }
  }
  const profiles = 'profiles' in value && Array.isArray(value.profiles) ? value.profiles : []
  const lendable = 'lendable' in value && Array.isArray(value.lendable) ? value.lendable : []
  return {
    connected: 'connected' in value && value.connected === true,
    profiles: profiles.filter(isProfile),
    lendable: lendable.filter(isLendable)
  }
}

export function OrchimeraChromeConnection(): React.JSX.Element {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<Snapshot>({
    connected: false,
    profiles: [],
    lendable: []
  })
  const [names, setNames] = useState<Record<string, string>>({})
  const read = (): void => {
    void window.api.orchimera
      ?.pluginRequest({ plugin: 'orchimera-browser', name: 'chrome.settings.read' })
      .then((response) => setSnapshot(parseSnapshot(response)))
      .catch(() => setSnapshot({ connected: false, profiles: [], lendable: [] }))
  }
  useEffect(read, [])
  return (
    <div data-settings-row="" className="space-y-3 py-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-medium">{t('orchimera.chrome.title', 'Chrome接続')}</div>
          <p className="text-xs text-muted-foreground">
            {t(
              'orchimera.chrome.description',
              'Orchimera拡張機能でつないだ本人のChromeプロファイルと、AIに渡せるタブです。'
            )}
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={read}>
          {t('orchimera.chrome.reload', '再読み込み')}
        </Button>
      </div>
      <p
        className={
          snapshot.connected ? 'text-xs text-status-success' : 'text-xs text-muted-foreground'
        }
      >
        {snapshot.connected
          ? t('orchimera.chrome.connectedProfiles', '{{count}}プロファイル接続中', {
              count: snapshot.profiles.length
            })
          : t('orchimera.chrome.disconnected', 'Chrome未接続')}
      </p>
      {snapshot.profiles.map((profile) => (
        <div key={profile.profileKey} className="flex items-center gap-2">
          <Input
            aria-label={t('orchimera.chrome.profileNameLabel', '{{name}}の表示名', {
              name: profile.name
            })}
            value={names[profile.profileKey] ?? profile.name}
            onChange={(event) =>
              setNames((current) => ({ ...current, [profile.profileKey]: event.target.value }))
            }
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void window.api.orchimera
                ?.pluginRequest({
                  plugin: 'orchimera-browser',
                  name: 'chrome.settings.rename',
                  input: {
                    profileKey: profile.profileKey,
                    name: names[profile.profileKey] ?? profile.name
                  }
                })
                .then(read)
            }}
          >
            {t('orchimera.chrome.saveName', '名前を保存')}
          </Button>
        </div>
      ))}
      {snapshot.lendable.map((tab) => (
        <div
          key={`${tab.profileKey}:${tab.tab}`}
          className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2"
        >
          <div className="min-w-0">
            <div className="truncate text-sm">
              {tab.title || tab.url || t('orchimera.chrome.untitledTab', '名前のないタブ')}
            </div>
            <div className="truncate text-xs text-muted-foreground">{tab.url}</div>
          </div>
          <Button
            size="sm"
            onClick={() => {
              void window.api.orchimera
                ?.pluginRequest({
                  plugin: 'orchimera-browser',
                  name: 'chrome.settings.lend',
                  input: { profileKey: tab.profileKey, tab: tab.tab }
                })
                .then(read)
            }}
          >
            {t('orchimera.chrome.lendToAi', 'AIに渡す')}
          </Button>
        </div>
      ))}
    </div>
  )
}
