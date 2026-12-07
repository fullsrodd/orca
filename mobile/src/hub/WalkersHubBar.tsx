import { Bot, CircleDot, Gavel, MessagesSquare, Mic, type LucideIcon } from 'lucide-react-native'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { colors, radii, spacing, typography } from '../theme/hub-theme'
import { openHubNativeDestination, type HubNativeDestination } from './hub-destinations'

type Props = {
  onOpenChat: () => void
  onOpenDot: (() => void) | null
  onOpenBots: (() => void) | null
}

const NATIVE_LABELS: Record<HubNativeDestination, string> = { voice: '音声', decisions: '判断' }

export function WalkersHubBar({ onOpenChat, onOpenDot, onOpenBots }: Props) {
  const openNative = async (destination: HubNativeDestination) => {
    if (!(await openHubNativeDestination(destination))) {
      Alert.alert(`${NATIVE_LABELS[destination]}を開けません`, 'このビルドには含まれていません。')
    }
  }
  return (
    <View style={styles.bar}>
      <HubButton
        icon={CircleDot}
        label="dot"
        onPress={() =>
          onOpenDot
            ? onOpenDot()
            : Alert.alert('dotを開けません', 'Orcaのコンピューターと接続すると使えます。')
        }
      />
      <HubButton
        icon={Bot}
        label="Bots"
        onPress={() =>
          onOpenBots
            ? onOpenBots()
            : Alert.alert('Botsを開けません', 'Orcaのコンピューターと接続すると使えます。')
        }
      />
      <HubButton icon={Mic} label={NATIVE_LABELS.voice} onPress={() => void openNative('voice')} />
      <HubButton
        icon={Gavel}
        label={NATIVE_LABELS.decisions}
        onPress={() => void openNative('decisions')}
      />
      <HubButton icon={MessagesSquare} label="チャット" onPress={onOpenChat} />
    </View>
  )
}

function HubButton({
  icon: Icon,
  label,
  onPress
}: {
  icon: LucideIcon
  label: string
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
      onPress={onPress}
    >
      <Icon size={16} color={colors.textSecondary} />
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md
  },
  button: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    height: 40,
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  buttonPressed: { backgroundColor: colors.bgRaised },
  label: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
})
