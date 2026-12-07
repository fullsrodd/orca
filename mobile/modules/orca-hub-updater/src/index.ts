import { Platform } from 'react-native'
import { requireOptionalNativeModule } from 'expo-modules-core'

type OrcaHubUpdaterModule = {
  installedVersionCode(): number
  canInstallPackages(): boolean
  openInstallPermissionSettings(): void
  downloadAndInstall(url: string): Promise<'pending-user-action'>
}

/** Null on iOS, the web shell and builds made before the updater existed. */
export const OrcaHubUpdater: OrcaHubUpdaterModule | null =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<OrcaHubUpdaterModule>('OrcaHubUpdater')
    : null
