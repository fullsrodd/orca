#!/bin/bash
# Builds the Orca Hub APK and publishes it for the in-app updater (src/hub/hub-update.ts),
# so the phone updates over the tailnet instead of `adb install` over USB. The directory is
# served by ~/voice-bridge/scripts/serve-apk.mjs (LaunchAgent jp.walkers.voice-bridge-apk).
#   HUB_SKIP_BUILD=1  publish the APK already built
#   HUB_MOBILE_SHELL=ota build the host-served mobile UI shell (default: native)
#   HUB_ADB_INSTALL=1 also `adb install -r` it (bootstrapping a phone without the updater)
#   HUB_EMULATOR=1    also include x86_64 and publish as orcahub-<code>-emulator.apk only,
#                     leaving latest.json alone (for the shared emulators behind `mlab`)
set -euo pipefail

# Lives in orchimera/plugins/orchimera-hub/scripts; the app is the repo's mobile/.
MOBILE_DIR="${HUB_MOBILE_DIR:-$(cd "$(dirname "$0")/../../../../mobile" && pwd)}"
# The Hub identity is opt-in in app.config.js (the official build stays unchanged).
export ORCA_MOBILE_VARIANT=hub
PUBLISH_DIR="${HUB_PUBLISH_DIR:-$HOME/orca-setup/hub-updates}"
APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
KEEP_APKS=3
MOBILE_SHELL="${HUB_MOBILE_SHELL:-native}"

case "$MOBILE_SHELL" in
  native|ota) ;;
  *)
    echo "HUB_MOBILE_SHELL must be native or ota (got: $MOBILE_SHELL)" >&2
    exit 1
    ;;
esac

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/orca-setup/tooling/node_modules/.bin:$PATH"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"

# Minutes since 2026-01-01 UTC: always increasing, and far inside Android's int range.
VERSION_CODE=$(( ($(date -u +%s) - 1767225600) / 60 ))
if [ -f "$PUBLISH_DIR/latest.json" ]; then
  PREVIOUS_CODE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).versionCode)' "$PUBLISH_DIR/latest.json")
  if [ "$VERSION_CODE" -le "$PREVIOUS_CODE" ]; then VERSION_CODE=$((PREVIOUS_CODE + 1)); fi
fi
VERSION_NAME=$(node -p "require('$MOBILE_DIR/app.json').expo.version")
COMMIT=$(git -C "$MOBILE_DIR" rev-parse --short HEAD)
if [ -n "$(git -C "$MOBILE_DIR" status --porcelain)" ]; then
  COMMIT="$COMMIT+dirty"
fi

ABIS=arm64-v8a
if [ "${HUB_EMULATOR:-}" = 1 ]; then
  ABIS=arm64-v8a,x86_64
fi

REMOTE_LIBRARY_ENV=""
if [ -n "${HUB_REMOTE_VOICE_LIBRARY_DIR:-}" ]; then
  printf -v VOICE_PATH '%q' "$HUB_REMOTE_VOICE_LIBRARY_DIR"
  REMOTE_LIBRARY_ENV="ORCA_HUB_VOICE_LIBRARY_DIR=$VOICE_PATH"
fi
if [ -n "${HUB_REMOTE_DECISION_LIBRARY_DIR:-}" ]; then
  printf -v DECISION_PATH '%q' "$HUB_REMOTE_DECISION_LIBRARY_DIR"
  REMOTE_LIBRARY_ENV="$REMOTE_LIBRARY_ENV ORCA_HUB_DECISION_LIBRARY_DIR=$DECISION_PATH"
fi
DEPS="$MOBILE_DIR/android/.winbuild-deps.txt"
if [ "${HUB_SKIP_BUILD:-}" != 1 ]; then
  # Built in home-win's WSL via `winbuild --wsl` (owner rule: no Gradle builds on the Mac; native
  # Windows crashed the JIT and hit CMake path limits). Only the APK, build.gradle and the
  # dependency list come back; the release key is the RN template's, so prebuild recreates it.
  # Gradle (4 GB heap) plus the Metro bundle peak near 8.5 GB; below that the cgroup throttles to a crawl.
  WINBUILD_WSL_MEM_HIGH=9G WINBUILD_WSL_MEM_MAX=10G "${HUB_WINBUILD_COMMAND:-winbuild}" run --wsl --dir mobile \
    --fetch mobile/android/app/build/outputs/apk/release \
    --fetch mobile/android/app/build.gradle \
    --fetch mobile/android/.winbuild-deps.txt \
    -- "npx -y pnpm@12.0.0 install --frozen-lockfile" \
    "&& $REMOTE_LIBRARY_ENV ORCA_MOBILE_VARIANT=hub ORCA_HUB_VERSION_CODE=$VERSION_CODE npx expo prebuild --platform android --no-install" \
    "&& cd android && export ORCA_MOBILE_VARIANT=hub ORCA_HUB_VERSION_CODE=$VERSION_CODE EXPO_PUBLIC_MOBILE_SHELL=$MOBILE_SHELL NODE_ENV=production" \
    "&& \$GRADLEW assembleRelease --max-workers=4 -PreactNativeArchitectures=$ABIS" \
    "&& \$GRADLEW -q :app:dependencies --configuration releaseRuntimeClasspath > .winbuild-deps.txt"
else
  VERSION_CODE=$(grep -m1 -o 'versionCode [0-9]*' "$MOBILE_DIR/android/app/build.gradle" | awk '{print $2}')
fi

if [ "${HUB_EMULATOR:-}" != 1 ] && [ -n "${PREVIOUS_CODE:-}" ] && [ "$VERSION_CODE" -le "$PREVIOUS_CODE" ]; then
  echo "refusing versionCode $VERSION_CODE: normal feed already has $PREVIOUS_CODE" >&2
  exit 1
fi

# Mixed okhttp/okio versions build fine but crash on device, so stop before the phone sees it.
node "$MOBILE_DIR/scripts/check-android-dependency-alignment.mjs" < "$DEPS"

if [ "${HUB_BUILD_ONLY:-}" = 1 ]; then
  echo "built $APK ($VERSION_NAME, $VERSION_CODE); publication deferred"
  exit 0
fi
mkdir -p "$PUBLISH_DIR"
if [ "${HUB_EMULATOR:-}" = 1 ]; then
  NAME="orcahub-$VERSION_CODE-emulator.apk"
  cp "$APK" "$PUBLISH_DIR/$NAME"
  echo "published $PUBLISH_DIR/$NAME (emulator; latest.json unchanged)"
  exit 0
fi
NAME="orcahub-$VERSION_CODE.apk"
cp "$APK" "$PUBLISH_DIR/$NAME.tmp" && mv "$PUBLISH_DIR/$NAME.tmp" "$PUBLISH_DIR/$NAME"
SHA256=$(shasum -a 256 "$PUBLISH_DIR/$NAME" | awk '{print $1}')
SIZE=$(wc -c < "$PUBLISH_DIR/$NAME" | tr -d ' ')
# Written last and renamed, so a phone never reads a manifest naming a half-copied APK.
node -e '
const [file, versionCode, versionName, apk, commit, sha256, size] = process.argv.slice(1)
require("fs").writeFileSync(file, JSON.stringify({
  versionCode: Number(versionCode), versionName, apk, commit, sha256, size: Number(size), builtAt: new Date().toISOString()
}, null, 2) + "\n")
' "$PUBLISH_DIR/latest.json.tmp" "$VERSION_CODE" "$VERSION_NAME" "$NAME" "$COMMIT" "$SHA256" "$SIZE"
mv "$PUBLISH_DIR/latest.json.tmp" "$PUBLISH_DIR/latest.json"
ls -1t "$PUBLISH_DIR"/orcahub-[0-9]*[0-9].apk | tail -n +$((KEEP_APKS + 1)) | xargs -r rm -f

if [ "${HUB_ADB_INSTALL:-}" = 1 ]; then
  adb install -r "$PUBLISH_DIR/$NAME"
fi

echo "published $NAME ($VERSION_NAME, $COMMIT)"
echo "first install without the updater: open http://100.93.56.107:48080/orcahub/$NAME on the phone"
