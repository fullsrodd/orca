import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { BookOpenCheck, ChevronLeft, RefreshCw } from 'lucide-react-native'
import type {
  LedgerViewerMessage,
  LedgerViewerOptions,
  LedgerViewerState
} from '../../../src/shared/orchimera/ledger-types'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { colors, spacing, typography } from '../theme/hub-theme'
import { MobileLedgerViewer } from './MobileLedgerViewer'
import { readMobileLedger, runMobileLedgerAction } from './mobile-ledger-operations'

export function MobileLedgerScreen() {
  const { hostId } = useLocalSearchParams<{ hostId: string }>()
  const router = useRouter()
  const { client, state: connection } = useHostClient(hostId)
  const view = useRef<LedgerViewerOptions>({ tab: 'tree' })
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [version, setVersion] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!client || connection !== 'connected') {
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await readMobileLedger(client, view.current)
      setHtml(result.html)
      setVersion((current) => current + 1)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setLoading(false)
    }
  }, [client, connection])

  useEffect(() => {
    void load()
  }, [load])

  const receive = useCallback(
    async (message: LedgerViewerMessage) => {
      if (message.type === 'view') {
        view.current = {
          tab: message.tab,
          item: message.selected ?? undefined,
          state:
            message.state ??
            ({
              version: 1,
              tab: message.tab,
              selected: message.selected ?? undefined
            } satisfies LedgerViewerState)
        }
        return
      }
      if (message.type === 'open') {
        view.current = { ...view.current, item: message.itemId }
        return
      }
      if (!client) {
        return
      }
      setLoading(true)
      setError(null)
      try {
        await runMobileLedgerAction(client, message)
        setNotice(
          message.type === 'state'
            ? message.state === 'open'
              ? '引き受けました'
              : '却下しました'
            : message.type === 'answer'
              ? `「${message.label}」と答えました`
              : message.type === 'revoke'
                ? 'AIの判断を取り消しました'
                : '提案を認めました'
        )
        await load()
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      } finally {
        setLoading(false)
      }
    },
    [client, load]
  )

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Pressable
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="戻る"
          hitSlop={8}
          onPress={() => router.back()}
        >
          <ChevronLeft size={24} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.titleWrap}>
          <BookOpenCheck size={18} color={colors.textPrimary} />
          <Text style={styles.title} numberOfLines={1}>
            仕事の台帳
          </Text>
        </View>
        <Pressable
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="台帳を再読み込み"
          disabled={loading || connection !== 'connected'}
          onPress={() => void load()}
        >
          <RefreshCw
            size={18}
            color={connection === 'connected' ? colors.textSecondary : colors.textMuted}
          />
        </Pressable>
      </View>
      {connection !== 'connected' ? (
        <View style={styles.center}>
          <Text style={styles.muted}>Macへ接続しています…</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorTitle}>台帳を開けませんでした</Text>
          <Text style={styles.muted}>{error}</Text>
          <Pressable style={styles.retryButton} onPress={() => void load()}>
            <Text style={styles.retryText}>もう一度試す</Text>
          </Pressable>
        </View>
      ) : html ? (
        <View style={styles.content}>
          {notice ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="通知を閉じる"
              onPress={() => setNotice(null)}
              style={styles.notice}
            >
              <Text style={styles.noticeText}>{notice}</Text>
            </Pressable>
          ) : null}
          <MobileLedgerViewer
            html={html}
            version={version}
            onMessage={(message) => void receive(message)}
          />
          {loading ? (
            <View style={styles.loadingOverlay}>
              <ActivityIndicator color={colors.textPrimary} />
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={colors.textPrimary} />
          <Text style={styles.muted}>台帳を読み込んでいます…</Text>
        </View>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    paddingHorizontal: spacing.sm
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '700' },
  content: { flex: 1, position: 'relative' },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl
  },
  muted: { color: colors.textSecondary, fontSize: typography.bodySize, textAlign: 'center' },
  errorTitle: { color: colors.textPrimary, fontSize: 16, fontWeight: '700' },
  retryButton: {
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: colors.bgRaised,
    paddingHorizontal: spacing.lg
  },
  retryText: { color: colors.textPrimary, fontWeight: '600' },
  notice: {
    minHeight: 40,
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    paddingHorizontal: spacing.md
  },
  noticeText: { color: colors.textPrimary, fontSize: typography.metaSize, textAlign: 'center' },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(17,17,17,0.38)'
  }
})
