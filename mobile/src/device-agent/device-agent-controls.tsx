import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/hub-theme'

export function Action({
  label,
  onPress,
  disabled = false,
  selected
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  selected?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, selected && styles.selected, disabled && styles.disabled]}
    >
      <Text style={selected ? styles.buttonTextSelected : styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title ? (
        <Text accessibilityRole="header" style={styles.heading}>
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  )
}

export function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  )
}

export function Step({ index, children }: { index: number; children: ReactNode }) {
  return (
    <View style={styles.step}>
      <Text style={styles.stepIndex}>{index}</Text>
      <View style={styles.stepBody}>{children}</View>
    </View>
  )
}

export const styles = StyleSheet.create({
  section: { gap: spacing.md, paddingBottom: spacing.xl },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel
  },
  heading: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  text: { color: colors.textSecondary, fontSize: typography.bodySize, lineHeight: 20 },
  note: { color: colors.textMuted, fontSize: typography.metaSize, lineHeight: 18 },
  code: { color: colors.textPrimary, fontFamily: typography.monoFamily },
  infoRow: { flexDirection: 'row', gap: spacing.md },
  infoLabel: { width: 72, color: colors.textMuted, fontSize: typography.bodySize },
  infoValue: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize },
  step: { flexDirection: 'row', gap: spacing.md },
  stepIndex: {
    width: 22,
    height: 22,
    borderRadius: 11,
    textAlign: 'center',
    lineHeight: 22,
    overflow: 'hidden',
    color: colors.textPrimary,
    backgroundColor: colors.bgRaised,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  stepBody: { flex: 1, gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  output: {
    color: colors.textPrimary,
    backgroundColor: colors.editorSurface,
    padding: spacing.md,
    borderRadius: radii.input,
    fontFamily: typography.monoFamily
  },
  input: {
    color: colors.textPrimary,
    backgroundColor: colors.bgRaised,
    borderRadius: radii.input,
    padding: spacing.md
  },
  button: {
    flexGrow: 1,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised
  },
  buttonText: { color: colors.textPrimary, fontSize: typography.bodySize, textAlign: 'center' },
  buttonTextSelected: {
    color: colors.onAccent,
    fontSize: typography.bodySize,
    fontWeight: '600',
    textAlign: 'center'
  },
  selected: { backgroundColor: colors.accentBlue },
  disabled: { opacity: 0.5 }
})

export const statusLabels = {
  ready: '待機中（未起動）',
  live: '実行中',
  exited: '終了',
  unverifiable: '状態未確認（Termuxで前の処理が残っていないか確認してください）'
}
export const actionLabels = {
  list: 'ファイル一覧を見る',
  read: 'ファイルを読む',
  move: 'ファイルを移動する',
  import: 'ファイルを取り込む'
}
