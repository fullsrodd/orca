import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import { Download } from 'lucide-react-native'
import { colors, radii, spacing, typography } from '../theme/hub-theme'
import {
  checkHubUpdate,
  formatHubBuild,
  readHubInstalledBuild,
  startHubUpdate,
  type HubUpdateManifest
} from './hub-update'

/** Offers the build last published on the Mac; checked on launch and whenever the app returns. */
export function HubUpdateBanner() {
  const [update, setUpdate] = useState<HubUpdateManifest | null>(null)
  const [state, setState] = useState<'idle' | 'downloading' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)

  const refresh = useCallback(() => {
    void checkHubUpdate().then(setUpdate)
  }, [])
  useEffect(() => {
    refresh()
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        refresh()
      }
    })
    return () => subscription.remove()
  }, [refresh])

  // No "update landed" notice: it covered the session tabs and the owner found it in the way.
  if (!update) {
    return null
  }
  const installed = readHubInstalledBuild()
  const install = async () => {
    setState('downloading')
    setMessage(null)
    try {
      const result = await startHubUpdate(update)
      setState('idle')
      if (result === 'needs-permission') {
        setMessage('「この提供元のアプリを許可」をオンにして戻り、もう一度押してください')
      }
    } catch (error) {
      setState('error')
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <View style={styles.banner}>
      <View style={styles.textBlock}>
        <Text style={styles.title}>新しいバージョンがあります</Text>
        <Text style={styles.meta} numberOfLines={2}>
          {message ??
            `${installed ? `入っている版 ${formatHubBuild(installed)} → ` : ''}配信済み ${formatHubBuild(update)}${update.commit ? ` (${update.commit.replace(/\+dirty$/, '').slice(0, 8)})` : ''}`}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="アップデート"
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        disabled={state === 'downloading'}
        onPress={() => void install()}
      >
        {state === 'downloading' ? (
          <ActivityIndicator size="small" color={colors.onAccent} />
        ) : (
          <Download size={15} color={colors.onAccent} />
        )}
        <Text style={styles.buttonLabel}>{state === 'downloading' ? '取得中' : '更新'}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  textBlock: { flex: 1, gap: 2 },
  title: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  meta: { color: colors.textMuted, fontSize: typography.metaSize },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    backgroundColor: colors.accentBlue
  },
  pressed: { opacity: 0.7 },
  buttonLabel: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '600' }
})
