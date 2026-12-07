import { Pressable, StyleSheet, Text, View } from 'react-native'
import { colors, radii, spacing } from '../theme/hub-theme'
import type { MobileAttentionHomeModel, MobileAttentionRow } from './mobile-attention-home-model'

type Props = {
  model: MobileAttentionHomeModel
  onOpen: (row: MobileAttentionRow) => void
  onOpenWaiting?: () => void
}

const CHIP_COLORS = {
  danger: { border: 'rgba(239,68,68,0.5)', text: '#fca5a5' },
  due: { border: 'rgba(59,130,246,0.5)', text: '#93c5fd' },
  lock: { border: 'rgba(245,158,11,0.5)', text: '#fcd34d' }
} as const

function Chips({ row }: { row: MobileAttentionRow }) {
  return (
    <View style={styles.kindRow}>
      <Text style={styles.kind}>{row.kindText}</Text>
      {row.chips.map((chip) => (
        <Text
          key={chip.key}
          style={[
            styles.chip,
            { borderColor: CHIP_COLORS[chip.tone].border, color: CHIP_COLORS[chip.tone].text }
          ]}
        >
          {chip.text}
        </Text>
      ))}
    </View>
  )
}

function Row({ row, onOpen }: { row: MobileAttentionRow; onOpen: () => void }) {
  return (
    <View style={styles.row} testID={`attention-row-${row.item.id}`}>
      <View style={styles.rowText}>
        <Chips row={row} />
        <Text style={styles.reason}>{row.reason}</Text>
        <Text style={styles.meta}>{row.meta}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onOpen}
        style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
      >
        <Text style={styles.buttonText}>{row.actionText}</Text>
      </Pressable>
    </View>
  )
}

/** Top of Home: one big card for a single request, a list for several, nothing for none. */
export function MobileHomeAttentionSection({ model, onOpen, onOpenWaiting }: Props) {
  const waiting =
    model.otherWaitingCount > 0 ? (
      <Pressable onPress={onOpenWaiting} accessibilityRole="button">
        <Text style={styles.waiting}>{`ほかに入力待ちの会話 ${model.otherWaitingCount}件 ›`}</Text>
      </Pressable>
    ) : null
  if (model.mode === 'none') {
    return waiting
  }
  if (model.mode === 'one') {
    const { row } = model
    return (
      <View style={styles.section}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>お願い</Text>
          <Text style={styles.headerSub}>1件</Text>
        </View>
        <View style={styles.card} testID={`attention-row-${row.item.id}`}>
          <View style={styles.kindRow}>
            <View style={styles.amberDot} />
            <Text style={styles.kind}>{`AIからのお願い ・ ${row.kindText}`}</Text>
          </View>
          <Text style={styles.cardReason}>{row.reason}</Text>
          <Text style={styles.meta}>
            {[row.meta, ...row.chips.map((chip) => chip.text)].join(' ・ ')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => onOpen(row)}
            style={({ pressed }) => [styles.bigButton, pressed && styles.buttonPressed]}
          >
            <Text style={styles.bigButtonText}>{row.actionText}</Text>
          </Pressable>
        </View>
        {waiting}
      </View>
    )
  }
  return (
    <View style={styles.section}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>お願い</Text>
        <Text style={styles.count}>{model.rows.length}</Text>
        <Text style={[styles.headerSub, styles.headerSubRight]}>期限 → 取り消せない → 待ち</Text>
      </View>
      <View style={styles.list}>
        {model.rows.map((row) => (
          <Row key={row.key} row={row} onOpen={() => onOpen(row)} />
        ))}
      </View>
      {waiting}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    paddingVertical: 6
  },
  headerTitle: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  headerSub: { fontSize: 11, color: colors.textMuted },
  headerSubRight: { marginLeft: 'auto' },
  count: {
    minWidth: 18,
    paddingHorizontal: 6,
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: '#c6613f',
    color: colors.onAccent,
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center'
  },
  list: { gap: 7 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.bgPanel,
    borderColor: colors.borderSubtle,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 10
  },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  kindRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  kind: { fontSize: 11.5, color: colors.textSecondary, fontWeight: '600' },
  chip: { fontSize: 10.5, borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, lineHeight: 17 },
  reason: { fontSize: 13.5, fontWeight: '600', color: colors.textPrimary, lineHeight: 19 },
  meta: { fontSize: 11.5, color: colors.textMuted },
  button: {
    backgroundColor: colors.accentBlue,
    borderRadius: radii.button,
    paddingHorizontal: 10,
    paddingVertical: 7
  },
  buttonPressed: { opacity: 0.8 },
  buttonText: { color: colors.onAccent, fontSize: 12.5, fontWeight: '600' },
  card: {
    backgroundColor: colors.bgPanel,
    borderColor: 'rgba(198,97,63,0.7)',
    borderWidth: 1,
    borderRadius: 12,
    padding: spacing.md,
    gap: 6
  },
  amberDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.statusAmber },
  cardReason: { fontSize: 16, fontWeight: '600', lineHeight: 22, color: colors.textPrimary },
  bigButton: {
    minHeight: 44,
    borderRadius: radii.button,
    backgroundColor: colors.accentBlue,
    alignItems: 'center',
    justifyContent: 'center'
  },
  bigButtonText: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
  waiting: { marginTop: 6, marginHorizontal: spacing.xs, fontSize: 12, color: colors.textMuted }
})
