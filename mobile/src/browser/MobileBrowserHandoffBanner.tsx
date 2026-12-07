import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/hub-theme'
import {
  HANDOFF_BANNER_COPY,
  type MobileBrowserHandoffBanner as BannerModel
} from './mobile-browser-handoff-banner-model'

type Props = {
  banner: BannerModel
  pending: boolean
  /** While the keyboard is up: one row, so the page keeps the room the person types into. */
  compact?: boolean
  onChange: (action: 'pause' | 'resume') => void
}

/**
 * Sits between the toolbar and the page rather than over it, so every pixel of the page stays
 * reachable while the person logs in or confirms.
 */
export function MobileBrowserHandoffBanner({ banner, pending, compact, onChange }: Props) {
  if (banner.kind === 'hidden') {
    return null
  }
  if (banner.kind === 'agent-active') {
    return (
      <View style={styles.quietRow} accessibilityRole="summary">
        <View style={[styles.dot, styles.dotActive]} />
        <Text style={styles.quietText} numberOfLines={1}>
          {banner.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={HANDOFF_BANNER_COPY.pause}
          disabled={pending}
          hitSlop={8}
          style={({ pressed }) => [
            styles.quietButton,
            pressed && styles.pressed,
            pending && styles.disabled
          ]}
          onPress={() => onChange('pause')}
        >
          <Text style={styles.quietButtonText}>{HANDOFF_BANNER_COPY.pause}</Text>
        </Pressable>
      </View>
    )
  }
  const reason =
    banner.kind === 'handoff' ? banner.reason : banner.kind === 'pausing' ? banner.reason : null
  const canResume = banner.kind !== 'pausing' && !pending
  if (compact) {
    return (
      <View style={styles.quietRow} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <View
          style={[styles.dot, banner.kind === 'handoff' ? styles.dotRequest : styles.dotPaused]}
        />
        <Text style={styles.compactText} numberOfLines={1}>
          {reason ?? banner.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={HANDOFF_BANNER_COPY.resume}
          accessibilityState={{ disabled: !canResume, busy: pending }}
          disabled={!canResume}
          hitSlop={8}
          style={({ pressed }) => [
            styles.compactButton,
            pressed && styles.primaryButtonPressed,
            !canResume && styles.disabled
          ]}
          onPress={() => onChange('resume')}
        >
          <Text style={styles.compactButtonText}>{HANDOFF_BANNER_COPY.resume}</Text>
        </Pressable>
      </View>
    )
  }
  return (
    <View style={styles.card} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <View style={styles.titleRow}>
        <View
          style={[styles.dot, banner.kind === 'handoff' ? styles.dotRequest : styles.dotPaused]}
        />
        <Text style={styles.title}>{banner.title}</Text>
      </View>
      {reason ? (
        <Text style={styles.reason} selectable>
          {reason}
        </Text>
      ) : null}
      {banner.kind !== 'pausing' ? <Text style={styles.hint}>{banner.hint}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={HANDOFF_BANNER_COPY.resume}
        accessibilityState={{ disabled: !canResume, busy: pending }}
        disabled={!canResume}
        style={({ pressed }) => [
          styles.primaryButton,
          pressed && styles.primaryButtonPressed,
          !canResume && styles.disabled
        ]}
        onPress={() => onChange('resume')}
      >
        {pending ? (
          <ActivityIndicator size="small" color={colors.onAccent} />
        ) : (
          <Text style={styles.primaryButtonText}>{HANDOFF_BANNER_COPY.resume}</Text>
        )}
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  dotRequest: {
    backgroundColor: colors.statusAmber
  },
  dotPaused: {
    backgroundColor: colors.textMuted
  },
  dotActive: {
    backgroundColor: colors.accentBlue
  },
  title: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  reason: {
    color: colors.textPrimary,
    fontSize: typography.titleSize - 2,
    lineHeight: 22,
    fontWeight: '600'
  },
  hint: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    lineHeight: 17
  },
  primaryButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.button,
    backgroundColor: colors.accentBlue
  },
  primaryButtonPressed: {
    opacity: 0.85
  },
  primaryButtonText: {
    color: colors.onAccent,
    fontSize: typography.bodySize + 2,
    fontWeight: '700'
  },
  quietRow: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  quietText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  quietButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  quietButtonText: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  compactText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize
  },
  compactButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.button,
    backgroundColor: colors.accentBlue
  },
  compactButtonText: {
    color: colors.onAccent,
    fontSize: typography.metaSize,
    fontWeight: '700'
  },
  pressed: {
    backgroundColor: colors.bgRaised
  },
  disabled: {
    opacity: 0.4
  }
})
