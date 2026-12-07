const fs = require('node:fs')
const path = require('node:path')
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')

const bundledScripts = [
  ['local_agent.py', 'orchimera-local-agent.py'],
  ['net_proxy.py', 'orchimera-net-proxy.py'],
  ['install_agents.sh', 'orchimera-install-agents.sh'],
  ['phone_mcp.py', 'orchimera-phone-mcp.py']
]

module.exports = function withDeviceAgent(config) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest
    const permissions = manifest['uses-permission'] ?? []
    if (
      !permissions.some(
        (entry) => entry.$?.['android:name'] === 'com.termux.permission.RUN_COMMAND'
      )
    ) {
      permissions.push({ $: { 'android:name': 'com.termux.permission.RUN_COMMAND' } })
    }
    manifest['uses-permission'] = permissions
    const queries = manifest.queries ?? []
    if (
      !queries.some((entry) =>
        entry.package?.some((pkg) => pkg.$?.['android:name'] === 'com.termux')
      )
    ) {
      queries.push({ package: [{ $: { 'android:name': 'com.termux' } }] })
    }
    manifest.queries = queries
    // The normal app already allows local HTTP for PC connections; retain its policy.
    return mod
  })
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const assets = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/assets')
      fs.mkdirSync(assets, { recursive: true })
      for (const [source, asset] of bundledScripts) {
        fs.copyFileSync(path.join(__dirname, '../device-agent', source), path.join(assets, asset))
      }
      return mod
    }
  ])
}
