// Bare expo-notifications defaults to sandbox entitlements while non-dev push-token.ts reports production, silently losing TestFlight/App Store pushes.
// Derive APNs mode from release workflow env; Expo still supplies app.json, including Fastlane version/buildNumber rewrites, for everything else.
const APS_ENVIRONMENT =
  process.env.ORCA_IOS_APS_ENVIRONMENT === 'production' ? 'production' : 'development'

// Orchimera Hub: the Walkers build installs next to the official app, so it needs its own Android
// applicationId and name. Opt-in (ORCA_MOBILE_VARIANT=hub) so the official build is unchanged.
const HUB_VARIANT = process.env.ORCA_MOBILE_VARIANT === 'hub'
const HUB_ANDROID_PACKAGE = 'jp.walkers.orcahub'
const HUB_APP_NAME = 'Orchimera'
// The embedded voice library needs Android 14 (API 34) and Kotlin 2.3 metadata.
const HUB_MIN_SDK = 34

function withHubBuildProperties(plugin) {
  if (!Array.isArray(plugin) || plugin[0] !== 'expo-build-properties') {
    return plugin
  }
  const { HUB_KOTLIN_VERSION } = require('./plugins/with-walkers-hub.js')
  const [name, options = {}] = plugin
  return [
    name,
    {
      ...options,
      android: { ...options.android, minSdkVersion: HUB_MIN_SDK, kotlinVersion: HUB_KOTLIN_VERSION }
    }
  ]
}

function withHubIdentity(config) {
  if (!HUB_VARIANT) {
    return config
  }
  return {
    ...config,
    name: HUB_APP_NAME,
    android: {
      ...config.android,
      package: HUB_ANDROID_PACKAGE,
      // The in-app updater only offers a higher versionCode; the publish script stamps one per build.
      ...(process.env.ORCA_HUB_VERSION_CODE
        ? { versionCode: Number(process.env.ORCA_HUB_VERSION_CODE) }
        : {})
    },
    plugins: [
      ...(config.plugins ?? []).map(withHubBuildProperties),
      './plugins/with-walkers-hub.js',
      './plugins/with-device-agent.js'
    ]
  }
}

module.exports = ({ config: baseConfig }) => withHubIdentity(buildConfig(baseConfig))

const buildConfig = (config) => ({
  ...config,
  // `expo run` installs a dev-client build cached for the current native fingerprint instead of
  // rebuilding; scripts/native-client.mjs populates the cache.
  buildCacheProvider: { plugin: './scripts/native-build-cache.cjs' },
  ios: {
    ...config.ios,
    entitlements: { ...config.ios?.entitlements, 'aps-environment': APS_ENVIRONMENT }
  },
  plugins: (config.plugins ?? []).map((plugin) =>
    plugin === 'expo-notifications'
      ? [
          'expo-notifications',
          {
            enableBackgroundRemoteNotifications: true,
            mode: APS_ENVIRONMENT,
            icon: './assets/notification-icon.png'
          }
        ]
      : plugin
  )
})
