import * as z from 'zod'
import { OrcaHubUpdater } from '../../modules/orca-hub-updater/src'
import { hubVersionName } from './hub-installed-build'

// Published by scripts/hub-publish-android.sh and served on the Mac's tailnet address by
// ~/voice-bridge/scripts/serve-apk.mjs (LaunchAgent jp.walkers.voice-bridge-apk).
export const HUB_UPDATE_BASE_URL = 'http://100.93.56.107:48080/orcahub/'

const manifestSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string(),
  // Why: the APK name is joined onto the base URL; refuse anything that could leave it.
  apk: z.string().regex(/^[A-Za-z0-9._-]+\.apk$/),
  commit: z.string().optional(),
  builtAt: z.string().optional()
})

export type HubUpdateManifest = z.output<typeof manifestSchema>

export function parseHubUpdateManifest(value: unknown): HubUpdateManifest | null {
  const parsed = manifestSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export type HubInstalledBuild = {
  versionCode: number
  versionName: string | null
}

/** What this phone runs; null on iOS, the web shell and builds without the updater. */
export function readHubInstalledBuild(): HubInstalledBuild | null {
  return OrcaHubUpdater
    ? {
        versionCode: OrcaHubUpdater.installedVersionCode(),
        versionName: hubVersionName()
      }
    : null
}

export function formatHubBuild(build: {
  versionCode: number
  versionName?: string | null
}): string {
  return build.versionName ? `${build.versionName} #${build.versionCode}` : `#${build.versionCode}`
}

/** The newer published build, or null when up to date, offline, or the updater is absent. */
export async function checkHubUpdate(): Promise<HubUpdateManifest | null> {
  if (!OrcaHubUpdater) {
    return null
  }
  try {
    const response = await fetch(`${HUB_UPDATE_BASE_URL}latest.json`, { cache: 'no-store' })
    if (!response.ok) {
      return null
    }
    const manifest = parseHubUpdateManifest(await response.json())
    return manifest && manifest.versionCode > OrcaHubUpdater.installedVersionCode()
      ? manifest
      : null
  } catch {
    // Off the tailnet or the Mac asleep: no news, not an error.
    return null
  }
}

export type HubUpdateStart = 'prompted' | 'needs-permission' | 'unavailable'

export async function startHubUpdate(manifest: HubUpdateManifest): Promise<HubUpdateStart> {
  if (!OrcaHubUpdater) {
    return 'unavailable'
  }
  if (!OrcaHubUpdater.canInstallPackages()) {
    OrcaHubUpdater.openInstallPermissionSettings()
    return 'needs-permission'
  }
  await OrcaHubUpdater.downloadAndInstall(`${HUB_UPDATE_BASE_URL}${manifest.apk}`)
  return 'prompted'
}
