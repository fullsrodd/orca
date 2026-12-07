import { useRouter } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { getNotificationNavigationTarget } from '../notifications/navigation/notification-routing'
import { useOpenNotificationRoute } from '../notifications/navigation/use-open-notification-route'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import { attentionRowNavigationData } from './attention-navigation-data'
import { buildMobileAttentionHomeModel } from './mobile-attention-home-model'
import { MobileHomeAttentionSection } from './MobileHomeAttentionSection'
import { useMobileAttentionInbox } from './use-mobile-attention-inbox'

/** Home's request section; renders nothing for hosts that do not serve the inbox. */
export function MobileHomeAttention({
  clients
}: {
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[]
}) {
  const snapshots = useMobileAttentionInbox(clients)
  const openRoute = useOpenNotificationRoute()
  const router = useRouter()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const handle = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(handle)
  }, [])
  const model = useMemo(() => buildMobileAttentionHomeModel(snapshots, now), [snapshots, now])
  return (
    <MobileHomeAttentionSection
      model={model}
      onOpen={(row) => {
        // A Mac app's request opens the Mac-app relay (Orchimera), which the stock routing does not know.
        if (row.item.target.kind === 'computer-app' && row.item.target.targetId) {
          router.push({
            pathname: '/orchimera/[hostId]/computer',
            params: { hostId: row.hostId, targetId: row.item.target.targetId }
          })
          return
        }
        const target = getNotificationNavigationTarget(
          attentionRowNavigationData(row.hostId, row.item)
        )
        if (target) {
          openRoute(target)
        }
      }}
    />
  )
}
