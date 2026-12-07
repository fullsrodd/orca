import { Platform } from 'react-native'
import { requireOptionalNativeModule } from 'expo-modules-core'

type OrcaHubKeepaliveModule = {
  start(): boolean
  stop(): boolean
}

/** Null on iOS, the web shell and builds made before the keepalive existed. */
export const OrcaHubKeepalive: OrcaHubKeepaliveModule | null =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<OrcaHubKeepaliveModule>('OrcaHubKeepalive')
    : null
