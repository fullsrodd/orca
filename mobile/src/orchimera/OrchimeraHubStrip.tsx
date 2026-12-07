// Orchimera Hub on Home: the Walkers bar (dot, Bots, voice, decisions, chat) and Orchimera's own
// screens (ledger, Mac apps' requests, phone terminal, cleanup), with the computer's open requests.
import Constants from 'expo-constants'
import { useRouter } from 'expo-router'
import { useEffect, useRef } from 'react'
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'
import { MobileHomeAttention } from '../attention/MobileHomeAttention'
import { WalkersHubBar } from '../hub/WalkersHubBar'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { colors, radii, spacing, typography } from '../theme/hub-theme'
import { openDotBot } from './open-dot'
import { reportHubBuild } from '../hub/hub-build-report'

const HUB_PACKAGE = 'jp.walkers.orcahub'

/** The Walkers build (app.config.js ORCA_MOBILE_VARIANT != upstream); the official build shows nothing. */
export function isOrchimeraHubBuild(): boolean {
  return Constants.expoConfig?.android?.package === HUB_PACKAGE
}

type Clients = readonly { hostId: string; client: RpcClient; state: ConnectionState }[]

export function OrchimeraHubStrip({
  clients,
  primaryHostId,
  onOpenBots
}: {
  clients: Clients
  primaryHostId: string | null
  onOpenBots: () => void
}) {
  const router = useRouter()
  // Each computer learns once per connection which Hub build this phone runs (its Hub panel shows it).
  const reported = useRef(new WeakSet<RpcClient>())
  useEffect(() => {
    for (const entry of clients) {
      if (entry.state === 'connected' && !reported.current.has(entry.client)) {
        reported.current.add(entry.client)
        void reportHubBuild(entry.client)
      }
    }
  }, [clients])
  const needHost = (open: (hostId: string) => void) => () =>
    primaryHostId
      ? open(primaryHostId)
      : Alert.alert('開けません', 'Orcaのコンピューターと接続すると使えます。')
  const links: { label: string; onPress: () => void }[] = [
    {
      label: '仕事の台帳',
      onPress: needHost((hostId) => router.push(`/orchimera/${hostId}/taskgod`))
    },
    { label: '片付け', onPress: needHost((hostId) => router.push(`/orchimera/${hostId}/cleanup`)) },
    { label: 'スマホ本体', onPress: () => router.push('/device-terminal') }
  ]
  return (
    <View>
      <WalkersHubBar
        onOpenChat={() => router.push('/hub-chat')}
        onOpenDot={() => {
          void openDotBot(clients).then((result) => {
            if (result === 'not-found') {
              Alert.alert(
                'dotを開けません',
                '接続中のコンピューターに「dot」というBotがありません。'
              )
            }
          })
        }}
        onOpenBots={onOpenBots}
      />
      <View style={styles.links}>
        {links.map((link) => (
          <Pressable
            key={link.label}
            accessibilityRole="button"
            accessibilityLabel={link.label}
            style={({ pressed }) => [styles.link, pressed && styles.linkPressed]}
            onPress={link.onPress}
          >
            <Text style={styles.linkLabel}>{link.label}</Text>
          </Pressable>
        ))}
      </View>
      <MobileHomeAttention clients={clients} />
    </View>
  )
}

const styles = StyleSheet.create({
  links: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm
  },
  link: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderRadius: radii.button,
    backgroundColor: colors.bgPanel
  },
  linkPressed: { backgroundColor: colors.bgRaised },
  linkLabel: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '600' }
})
