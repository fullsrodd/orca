import { ChevronLeft } from 'lucide-react-native'
import { useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { HUB_CHAT_URL } from '../src/hub/hub-destinations'
import { colors, spacing, typography } from '../src/theme/hub-theme'

export default function HubChatScreen() {
  const router = useRouter()
  const webView = useRef<WebView>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [failed, setFailed] = useState(false)

  // Why: the hardware back button should walk the chat's own history before leaving it.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canGoBack) {
        return false
      }
      webView.current?.goBack()
      return true
    })
    return () => subscription.remove()
  }, [canGoBack])

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Back"
          style={styles.backButton}
          onPress={() => router.back()}
        >
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        <Text style={styles.title}>チャット</Text>
      </View>
      {failed ? (
        <View style={styles.centered}>
          <Text style={styles.message}>
            Chathubに接続できません。Tailscaleの接続を確認してください。
          </Text>
          <Pressable style={styles.retry} onPress={() => setFailed(false)}>
            <Text style={styles.retryText}>再読み込み</Text>
          </Pressable>
        </View>
      ) : (
        <WebView
          ref={webView}
          source={{ uri: HUB_CHAT_URL }}
          style={styles.webView}
          domStorageEnabled
          onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
          onError={() => setFailed(true)}
        />
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm
  },
  backButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  title: {
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '700',
    marginLeft: spacing.xs
  },
  webView: { flex: 1, backgroundColor: colors.bgBase },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.lg
  },
  message: { color: colors.textSecondary, fontSize: typography.bodySize, textAlign: 'center' },
  retry: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: 6,
    backgroundColor: colors.bgRaised
  },
  retryText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
})
