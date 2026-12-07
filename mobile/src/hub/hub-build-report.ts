import * as z from 'zod'
import { OrcaHubUpdater } from '../../modules/orca-hub-updater/src'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { requestOrchimera } from '../orchimera/orchimera-request'
import { hubVersionName } from './hub-installed-build'

/** Tells the computer which Hub build this phone runs (orchimera-hub plugin), so it can tell
 *  "published" from "installed". A computer without the plugin refuses; that is a skip. */
export async function reportHubBuild(client: UnvalidatedRpcRequestPort): Promise<void> {
  if (!OrcaHubUpdater) {
    return
  }
  const versionName = hubVersionName()
  await requestOrchimera(
    client,
    'orchimera-hub',
    'mobile.hub.reportBuild',
    { versionCode: OrcaHubUpdater.installedVersionCode(), ...(versionName ? { versionName } : {}) },
    z.object({ recorded: z.boolean() }),
    5_000
  ).catch(() => null)
}
