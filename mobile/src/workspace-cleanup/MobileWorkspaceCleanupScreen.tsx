import { useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Check, ChevronLeft, Square } from 'lucide-react-native'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useNow } from '../hooks/use-now'
import { colors, radii, spacing, typography } from '../theme/hub-theme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  useMobileWorkspaceCleanup,
  type MobileWorkspaceCleanupGit,
  type MobileWorkspaceCleanupRow
} from './use-mobile-workspace-cleanup'

const DAY_MS = 24 * 60 * 60 * 1000

function gitLabel(git: MobileWorkspaceCleanupGit | null): { text: string; warn: boolean } {
  if (!git) {
    return { text: '変更を確認中…', warn: false }
  }
  switch (git.kind) {
    case 'clean':
      return { text: '未保存の変更なし', warn: false }
    case 'dirty':
      return { text: `未コミットの変更 ${git.changeCount}件`, warn: true }
    case 'unpushed':
      return { text: `未プッシュのコミット ${git.ahead}件`, warn: true }
    case 'error':
      return { text: '変更の有無を確認できません', warn: true }
  }
}

function Row({
  row,
  now,
  checked,
  onToggle
}: {
  row: MobileWorkspaceCleanupRow
  now: number
  checked: boolean
  onToggle: () => void
}) {
  const age =
    row.lastActivityAt === 0
      ? '使用日不明'
      : `${Math.floor((now - row.lastActivityAt) / DAY_MS)}日前`
  const git = gitLabel(row.git)
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      {checked ? (
        <Check size={18} color={colors.accentBlue} strokeWidth={2.4} />
      ) : (
        <Square size={18} color={colors.textMuted} strokeWidth={2} />
      )}
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {row.displayName}
        </Text>
        <Text style={styles.rowMeta} numberOfLines={1}>
          {row.repo} · {age}
          {row.reasons.includes('archived') ? ' · アーカイブ済み' : ''}
          {row.reasons.length > 0 ? ' · 整理候補' : ''}
        </Text>
        <Text style={[styles.rowMeta, git.warn && styles.warn]}>{git.text}</Text>
      </View>
    </Pressable>
  )
}

/** Mobile twin of the desktop "Clean up old workspaces" dialog. */
export function MobileWorkspaceCleanupScreen({
  client,
  connected,
  onBack
}: {
  client: RpcClient | null
  connected: boolean
  onBack: () => void
}) {
  const cleanup = useMobileWorkspaceCleanup(client, connected)
  const now = useNow(60_000)
  const [confirming, setConfirming] = useState(false)
  const selectedRows = cleanup.rows?.filter((row) => cleanup.selected.has(row.worktreeId)) ?? []
  const risky = selectedRows.filter((row) => row.git?.kind !== 'clean').length
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={8} accessibilityLabel="戻る">
          <ChevronLeft size={22} color={colors.textSecondary} />
        </Pressable>
        <Text style={styles.title}>不要なワークスペースを整理</Text>
      </View>
      <Text style={styles.lead}>
        古い順です。30日使っていないか、アーカイブして7日たった変更なしのものを選択済みにしています。端末が開いているもの・ピン留め・メインは出しません。
      </Text>
      {cleanup.loadError ? (
        <Text style={[styles.lead, styles.warn]}>{cleanup.loadError}</Text>
      ) : null}
      {cleanup.failures.length > 0 ? (
        <Text style={[styles.lead, styles.warn]}>
          削除できませんでした: {cleanup.failures.join(', ')}
        </Text>
      ) : null}
      {cleanup.rows === null ? (
        <ActivityIndicator style={styles.loading} color={colors.textSecondary} />
      ) : (
        <FlatList
          data={cleanup.rows}
          keyExtractor={(row) => row.worktreeId}
          renderItem={({ item }) => (
            <Row
              row={item}
              now={now}
              checked={cleanup.selected.has(item.worktreeId)}
              onToggle={() => cleanup.toggle(item.worktreeId)}
            />
          )}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          ListEmptyComponent={<Text style={styles.lead}>整理できるワークスペースはありません</Text>}
          contentContainerStyle={styles.list}
        />
      )}
      <Pressable
        style={({ pressed }) => [
          styles.deleteButton,
          (selectedRows.length === 0 || cleanup.removing) && styles.disabled,
          pressed && styles.pressed
        ]}
        disabled={selectedRows.length === 0 || cleanup.removing}
        onPress={() => setConfirming(true)}
      >
        {cleanup.removing ? <ActivityIndicator size="small" color={colors.onAccent} /> : null}
        <Text style={styles.deleteLabel}>
          {cleanup.removing ? '削除中…' : `${selectedRows.length}件を削除`}
        </Text>
      </Pressable>
      <ConfirmModal
        visible={confirming}
        title={`${selectedRows.length}件のワークスペースを削除`}
        message={
          risky > 0
            ? `うち${risky}件は未保存の変更があるか確認できていません。その変更も失われます。`
            : 'ワークツリーとそのブランチを削除します。'
        }
        confirmLabel="削除"
        cancelLabel="キャンセル"
        destructive
        onConfirm={() => {
          setConfirming(false)
          void cleanup.removeSelected()
        }}
        onCancel={() => setConfirming(false)}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  lead: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm
  },
  loading: { marginTop: spacing.xl },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  rowMeta: { color: colors.textMuted, fontSize: typography.metaSize },
  warn: { color: colors.statusAmber },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.borderSubtle },
  deleteButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    margin: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.button,
    backgroundColor: colors.statusRed
  },
  deleteLabel: { color: colors.onAccent, fontSize: typography.bodySize, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 }
})
