import { StyleSheet } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/hub-theme'

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    paddingHorizontal: spacing.sm
  },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '700'
  },
  searchWrap: {
    margin: spacing.md,
    marginBottom: spacing.sm,
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel,
    paddingHorizontal: spacing.md
  },
  searchInput: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize },
  filters: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  filter: {
    minHeight: 36,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    paddingHorizontal: spacing.md
  },
  filterActive: { backgroundColor: colors.bgRaised },
  filterText: { color: colors.textSecondary, fontSize: typography.metaSize, fontWeight: '600' },
  filterTextActive: { color: colors.textPrimary },
  count: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  row: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  },
  workDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.textMuted },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600',
    lineHeight: 20
  },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  meta: { color: colors.textMuted, fontSize: typography.metaSize },
  attention: { color: colors.statusAmber, fontSize: typography.metaSize },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl
  },
  errorText: { color: colors.textSecondary, fontSize: typography.bodySize, textAlign: 'center' },
  detail: { flex: 1 },
  detailContent: { paddingBottom: spacing.xl * 2 },
  backToList: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    paddingHorizontal: spacing.lg
  },
  backText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  statePill: {
    alignSelf: 'flex-start',
    marginHorizontal: spacing.lg,
    marginTop: spacing.lg,
    borderRadius: radii.button,
    backgroundColor: colors.bgRaised,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  stateText: { color: colors.textSecondary, fontSize: typography.metaSize, fontWeight: '600' },
  detailTitle: {
    color: colors.textPrimary,
    fontSize: 22,
    lineHeight: 29,
    fontWeight: '700',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md
  },
  outcome: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: 22,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  },
  description: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    lineHeight: 22,
    paddingTop: spacing.sm
  },
  askCard: {
    margin: spacing.lg,
    borderWidth: 1,
    borderColor: colors.statusAmber,
    borderRadius: radii.card,
    backgroundColor: colors.bgPanel,
    padding: spacing.md
  },
  askQuestion: {
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: 21,
    fontWeight: '600',
    paddingTop: spacing.sm
  },
  optionLine: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingTop: spacing.md },
  optionButton: {
    minHeight: 40,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    paddingHorizontal: spacing.md
  },
  optionRecommended: { backgroundColor: colors.bgRaised },
  optionDisabled: { opacity: 0.55 },
  optionText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    borderWidth: 1,
    borderColor: colors.statusRed,
    borderRadius: radii.card,
    padding: spacing.md
  },
  relations: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.borderSubtle },
  relationBlock: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  sectionLabel: { color: colors.textMuted, fontSize: typography.metaSize, fontWeight: '600' },
  relationRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  relationText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: 21,
    paddingTop: spacing.xs
  },
  muted: { color: colors.textMuted, fontSize: typography.bodySize, paddingTop: spacing.xs },
  section: { padding: spacing.lg, borderBottomWidth: 1, borderBottomColor: colors.borderSubtle },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md
  },
  sectionTitle: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '700' },
  childRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  childTitle: { flex: 1, color: colors.textPrimary, fontSize: typography.bodySize },
  historyToggle: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  runRow: {
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  runState: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '700' }
})
