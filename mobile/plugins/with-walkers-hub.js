const path = require('node:path')
const fs = require('node:fs')
const {
  withAndroidManifest,
  withAppBuildGradle,
  withGradleProperties,
  withProjectBuildGradle,
  withSettingsGradle,
  AndroidConfig
} = require('expo/config-plugins')

// Why: Orca Hub ships the Walkers voice and decision apps inside this APK as Android
// library modules that live in their own repositories. Expo regenerates android/ on every
// prebuild, so the wiring has to be replayed from here rather than edited by hand.
//
// Each library is optional: a checkout that is missing on this machine is skipped, and the
// hub button for it reports that the build does not include it.
const LIBRARIES = [
  {
    module: 'voice',
    dirEnv: 'ORCA_HUB_VOICE_LIBRARY_DIR',
    defaultDir: path.join(process.env.HOME ?? '', 'voice-remote-android', 'voice'),
    activity: 'jp.walkers.voiceremote.ui.MainActivity',
    action: 'jp.walkers.orcahub.action.OPEN_VOICE',
    // Applied by the library without versions, so the host build has to supply them.
    gradlePlugins: ['compose-compiler-gradle-plugin', 'kotlin-serialization']
  },
  {
    module: 'decision',
    dirEnv: 'ORCA_HUB_DECISION_LIBRARY_DIR',
    defaultDir: path.join(process.env.HOME ?? '', 'DecisionDeck', 'android', 'decision'),
    activity: 'com.walkers.decision.MainActivity',
    action: 'jp.walkers.orcahub.action.OPEN_DECISIONS'
  }
]

function presentLibraries() {
  return LIBRARIES.map((library) => ({
    ...library,
    dir: process.env[library.dirEnv] || library.defaultDir
  })).filter(
    (library) =>
      fs.existsSync(path.join(library.dir, 'build.gradle')) ||
      fs.existsSync(path.join(library.dir, 'build.gradle.kts'))
  )
}

const MARKER = '// walkers-hub libraries'
const KOTLIN_CLASSPATH = "classpath('org.jetbrains.kotlin:kotlin-gradle-plugin')"
// The voice library's dependencies need Kotlin 2.2 or newer; app.config.js sets the same
// value as the project's Kotlin version.
const HUB_KOTLIN_VERSION = '2.2.20'
const HUB_GRADLE_JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1536m'

const END_MARKER = '// end walkers-hub libraries'

// Why replace rather than append once: prebuild without --clean reuses the previous
// android/ files, so a library added later must rewrite the block, not be skipped.
function replaceBlock(contents, body) {
  const start = contents.indexOf(MARKER)
  const end = contents.indexOf(END_MARKER)
  const base =
    start !== -1 && end > start
      ? contents.slice(0, start) + contents.slice(end + END_MARKER.length)
      : contents
  return `${base.trimEnd()}\n\n${MARKER}\n${body}\n${END_MARKER}\n`
}

module.exports = function withWalkersHub(config) {
  const libraries = presentLibraries()

  config = withSettingsGradle(config, (cfg) => {
    const lines = libraries.flatMap((library) => [
      `include ':${library.module}'`,
      `project(':${library.module}').projectDir = new File(${JSON.stringify(library.dir)})`
    ])
    cfg.modResults.contents = replaceBlock(cfg.modResults.contents, lines.join('\n'))
    return cfg
  })

  config = withProjectBuildGradle(config, (cfg) => {
    const artifacts = libraries.flatMap((library) => library.gradlePlugins ?? [])
    cfg.modResults.contents = cfg.modResults.contents
      .split('\n')
      .filter(
        (line) =>
          !line.includes(MARKER) &&
          !/org\.jetbrains\.kotlin:(compose-compiler-gradle-plugin|kotlin-serialization):/.test(
            line
          )
      )
      .join('\n')
    if (artifacts.length > 0) {
      if (!cfg.modResults.contents.includes(KOTLIN_CLASSPATH)) {
        throw new Error(
          'with-walkers-hub: the root build.gradle no longer declares the Kotlin plugin classpath'
        )
      }
      const lines = artifacts.map(
        (artifact) => `    classpath('org.jetbrains.kotlin:${artifact}:${HUB_KOTLIN_VERSION}')`
      )
      cfg.modResults.contents = cfg.modResults.contents.replace(
        KOTLIN_CLASSPATH,
        `${KOTLIN_CLASSPATH}\n    ${MARKER}\n${lines.join('\n')}`
      )
    }
    return cfg
  })

  config = withAppBuildGradle(config, (cfg) => {
    const lines = libraries.map((library) => `    implementation project(':${library.module}')`)
    cfg.modResults.contents = replaceBlock(
      cfg.modResults.contents,
      `dependencies {\n${lines.join('\n')}\n}`
    )
    return cfg
  })

  // Why: with two extra library modules the template's Metaspace ceiling is exhausted
  // partway through the release build ("OutOfMemoryError: Metaspace").
  config = withGradleProperties(config, (cfg) => {
    cfg.modResults = cfg.modResults.filter(
      (item) => !(item.type === 'property' && item.key === 'org.gradle.jvmargs')
    )
    cfg.modResults.push({ type: 'property', key: 'org.gradle.jvmargs', value: HUB_GRADLE_JVM_ARGS })
    return cfg
  })

  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults
    manifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools'
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest)
    application.activity = (application.activity ?? []).filter(
      (activity) => !libraries.some((library) => library.activity === activity.$['android:name'])
    )
    for (const library of libraries) {
      // Why exported: React Native starts these with an implicit intent, which Android 14+
      // only delivers to exported activities. The action is specific to this app.
      application.activity.push({
        $: {
          'android:name': library.activity,
          'android:exported': 'true',
          'tools:node': 'merge',
          'tools:replace': 'android:exported'
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': library.action } }],
            category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }]
          }
        ]
      })
    }
    return cfg
  })
}

module.exports.HUB_KOTLIN_VERSION = HUB_KOTLIN_VERSION
