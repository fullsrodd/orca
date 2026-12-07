import { useLocalSearchParams, useRouter } from 'expo-router'
import { useHostClient } from '../../../src/transport/connection/host-client-hooks'
import { MobileWorkspaceCleanupScreen } from '../../../src/workspace-cleanup/MobileWorkspaceCleanupScreen'

export default function WorkspaceCleanupRoute() {
  const router = useRouter()
  const { hostId } = useLocalSearchParams<{ hostId: string }>()
  const { client, state } = useHostClient(hostId)
  return (
    <MobileWorkspaceCleanupScreen
      client={client}
      connected={state === 'connected'}
      onBack={() => (router.canGoBack() ? router.back() : router.replace(`/h/${hostId}`))}
    />
  )
}
