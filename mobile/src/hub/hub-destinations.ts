import { Linking, Platform } from 'react-native'

// Why actions, not class names: the embedded Walkers libraries keep their own package
// names, and React Native can only start an activity by intent action. The config plugin
// (plugins/with-walkers-hub.js) declares these actions on the embedded activities in this
// app's manifest only, so the standalone copies of those apps never answer them.
export const HUB_INTENT_ACTIONS = {
  voice: 'jp.walkers.orcahub.action.OPEN_VOICE',
  decisions: 'jp.walkers.orcahub.action.OPEN_DECISIONS'
} as const

// Chathub is a web app served on the tailnet; it has no native part to embed.
export const HUB_CHAT_URL = 'https://desktop-2h2gh54.taileb1f4b.ts.net:8443/'

export type HubNativeDestination = keyof typeof HUB_INTENT_ACTIONS

// Mirrors VoiceRemote.EXTRA_* in the embedded voice library.
const VOICE_EXTRA = {
  target: 'jp.walkers.voiceremote.extra.TARGET',
  sessionId: 'jp.walkers.voiceremote.extra.SESSION_ID',
  sessionTitle: 'jp.walkers.voiceremote.extra.SESSION_TITLE',
  startCall: 'jp.walkers.voiceremote.extra.START_CALL',
  callName: 'jp.walkers.voiceremote.extra.CALL_NAME',
  dotHostId: 'jp.walkers.voiceremote.extra.DOT_HOST_ID',
  dotRuntimeId: 'jp.walkers.voiceremote.extra.DOT_RUNTIME_ID',
  dotDirectRequired: 'jp.walkers.voiceremote.extra.DOT_DIRECT_REQUIRED'
} as const

/** An Orca agent pane to talk to (`tabId:leafId`), or the user's dot. */
export type HubVoiceSelection =
  | { paneKey: string; title: string }
  | { dot: true; name: string; runtimeId?: string; hostId?: string; directRequired?: boolean }

/** The embedded native screens exist only in the Android build; other platforms have no call. */
export const canOpenHubNativeDestinations = (): boolean => Platform.OS === 'android'

/** Opens an embedded native screen. Resolves false when this build does not include it. */
export async function openHubNativeDestination(
  destination: HubNativeDestination,
  voiceSelection?: HubVoiceSelection
): Promise<boolean> {
  if (!canOpenHubNativeDestinations()) {
    return false
  }
  const extras =
    destination !== 'voice' || !voiceSelection
      ? undefined
      : 'dot' in voiceSelection
        ? [
            { key: VOICE_EXTRA.target, value: 'dot' },
            // Why start at once: tapping call on the dot is calling it, as in Codex.
            { key: VOICE_EXTRA.startCall, value: 'true' },
            { key: VOICE_EXTRA.callName, value: voiceSelection.name },
            ...(voiceSelection.directRequired
              ? [{ key: VOICE_EXTRA.dotDirectRequired, value: 'true' }]
              : []),
            ...(voiceSelection.hostId
              ? [{ key: VOICE_EXTRA.dotHostId, value: voiceSelection.hostId }]
              : []),
            ...(voiceSelection.runtimeId
              ? [{ key: VOICE_EXTRA.dotRuntimeId, value: voiceSelection.runtimeId }]
              : [])
          ]
        : [
            { key: VOICE_EXTRA.target, value: 'orca' },
            { key: VOICE_EXTRA.sessionId, value: voiceSelection.paneKey },
            { key: VOICE_EXTRA.sessionTitle, value: voiceSelection.title }
          ]
  try {
    await Linking.sendIntent(HUB_INTENT_ACTIONS[destination], extras)
    return true
  } catch {
    return false
  }
}
