// Orchimera Hub, Mac side: the phone reports the Hub build it runs (mobile.hub.reportBuild, reached
// through the host's orchimera.request); the panel shows it beside the build published for the
// in-app updater (<HUB_PUBLISH_DIR or ~/orca-setup/hub-updates>/latest.json, see scripts/).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { userInfo } from 'node:os'

export function publishDir(env = process.env) {
  return env.HUB_PUBLISH_DIR || join(env.ORCHIMERA_HOME || userInfo().homedir, 'orca-setup', 'hub-updates')
}

export function checkedBuild(input) {
  const versionCode = Number(input?.versionCode)
  if (!Number.isInteger(versionCode) || versionCode <= 0 || versionCode > 2_100_000_000) return null
  const versionName = typeof input?.versionName === 'string' ? input.versionName.slice(0, 64) : undefined
  return { versionCode, ...(versionName ? { versionName } : {}) }
}

async function readPublished(dir) {
  try {
    const latest = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8'))
    return Number.isInteger(latest?.versionCode)
      ? { versionCode: latest.versionCode, versionName: typeof latest.versionName === 'string' ? latest.versionName : undefined }
      : null
  } catch {
    return null
  }
}

export default async function activate(orca) {
  orca.panels.handle('mobile.hub.reportBuild', async (input) => {
    const build = checkedBuild(input)
    if (!build) return { recorded: false }
    await orca.host.call('storage.set', { key: 'reportedBuild', value: { ...build, at: new Date().toISOString() } })
    return { recorded: true }
  })
  orca.panels.handle('hub.read', async () => ({
    reported: (await orca.host.call('storage.get', { key: 'reportedBuild' }).catch(() => null))?.value ?? null,
    published: await readPublished(publishDir())
  }))
}
