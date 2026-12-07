import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileBrowserHandoffBanner } from '../browser/MobileBrowserHandoffBanner'
import {
  HANDOFF_BANNER_COPY,
  mobileBrowserHandoffBanner
} from '../browser/mobile-browser-handoff-banner-model'
import { colors, radii, spacing } from '../theme/hub-theme'
import { useHostClient } from '../transport/connection/host-client-hooks'
import {
  computerRelayControl,
  computerRelayInput,
  computerWindowcast,
  type MobileComputerRelayState,
  type MobileComputerWindowcast
} from './mobile-computer-relay-operations'
import {
  COMPUTER_RELAY_LOCKED_COPY,
  computerRelayElementsEnabled,
  computerRelayInputEnabled,
  computerRelayInputHint,
  computerRelayKeyAllowed,
  computerRelayRefusedNotice,
  computerRelayTapFraction,
  computerRelayView
} from './mobile-computer-relay-model'
import { MobileComputerRelayElementList } from './MobileComputerRelayElementList'
import type { z } from 'zod'
import type { ComputerRelayInputParams } from '../../../src/shared/orchimera/computer-relay-params'

type RelayInput = z.input<typeof ComputerRelayInputParams>['input']

const FRAME_INTERVAL_MS = 500
// The element list changes only when the app does; a slower poll spares the locked Mac.
const ELEMENTS_INTERVAL_MS = 1000
const KEYS = [
  { key: 'Return', label: '改行' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Escape', label: 'Esc' },
  { key: 'Delete', label: '⌫' },
  { key: 'Left', label: '←' },
  { key: 'Right', label: '→' }
] as const

/** "Mac のアプリ": the handed-over app's window, its banner, and the person's input. */
export function MobileComputerRelayScreen() {
  const { hostId, targetId } = useLocalSearchParams<{ hostId: string; targetId: string }>()
  const { client, state: connection } = useHostClient(hostId)
  const [cast, setCast] = useState<MobileComputerWindowcast | null>(null)
  const [control, setControl] = useState<MobileComputerRelayState | null>(null)
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const box = useRef({ width: 0, height: 0 })

  // One frame in flight at most, so a slow link never stacks requests; the element list polls slower.
  useEffect(() => {
    if (!client || connection !== 'connected' || !targetId) {
      return
    }
    let stopped = false
    let inFlight = false
    let showingElements = false
    let lastStartedAt = 0
    const round = (): void => {
      const now = Date.now()
      if (inFlight || (showingElements && now - lastStartedAt < ELEMENTS_INTERVAL_MS)) {
        return
      }
      inFlight = true
      lastStartedAt = now
      void computerWindowcast
        .request(client, { targetId, maxEdge: 1280, lockedElements: true })
        .then((response) => {
          const verdict = stopped ? null : computerWindowcast.interpret(response)
          if (verdict?.accepted) {
            setCast(verdict.value)
            if (verdict.value.state) {
              setControl(verdict.value.state)
            }
            showingElements = verdict.value.kind === 'elements'
          }
        })
        .catch(() => {
          // A dropped frame is replaced by the next round.
        })
        .finally(() => {
          inFlight = false
        })
    }
    round()
    const interval = setInterval(round, FRAME_INTERVAL_MS)
    return () => {
      stopped = true
      clearInterval(interval)
    }
  }, [client, connection, targetId])

  const change = useCallback(
    async (action: 'pause' | 'resume') => {
      if (!client || !targetId) {
        return
      }
      setPending(true)
      const response = await computerRelayControl
        .request(client, { targetId, action })
        .catch(() => null)
      setPending(false)
      const verdict = response ? computerRelayControl.interpret(response) : null
      if (verdict?.accepted) {
        setControl(verdict.value)
        setNotice(action === 'resume' ? HANDOFF_BANNER_COPY.resumed : HANDOFF_BANNER_COPY.paused)
      } else {
        setNotice(HANDOFF_BANNER_COPY.failed)
      }
    },
    [client, targetId]
  )

  const send = useCallback(
    async (input: RelayInput): Promise<boolean> => {
      if (!client || !targetId) {
        return false
      }
      const response = await computerRelayInput
        .request(client, { targetId, input })
        .catch(() => null)
      const verdict = response ? computerRelayInput.interpret(response) : null
      if (!verdict?.accepted) {
        setNotice('届きませんでした。もう一度お試しください')
        return false
      }
      if (verdict.value.path === 'refused') {
        setNotice(computerRelayRefusedNotice(verdict.value.reason))
        return false
      }
      return true
    },
    [client, targetId]
  )

  const view = computerRelayView(cast)
  const inputEnabled = computerRelayInputEnabled(control, cast)
  const frameRef =
    cast?.kind === 'frame' && cast.epoch !== undefined && cast.crop && cast.mainOrigin
      ? { epoch: cast.epoch, crop: cast.crop, mainOrigin: cast.mainOrigin }
      : null
  const banner = mobileBrowserHandoffBanner(
    control ? { ...control, browserPageId: control.targetId } : null
  )

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.top}>
        <Text
          style={styles.title}
          numberOfLines={1}
        >{`Mac のアプリ ・ ${control?.appName ?? ''}`}</Text>
      </View>
      <MobileBrowserHandoffBanner
        banner={banner}
        pending={pending}
        onChange={(action) => void change(action)}
      />
      {view.kind === 'frame' && view.elementsOnly ? (
        <Text style={[styles.note, styles.warn]}>{COMPUTER_RELAY_LOCKED_COPY.frameNote}</Text>
      ) : null}
      <View
        style={styles.page}
        onLayout={(event) => {
          box.current = {
            width: event.nativeEvent.layout.width,
            height: event.nativeEvent.layout.height
          }
        }}
      >
        {view.kind === 'frame' ? (
          <Pressable
            style={styles.fill}
            disabled={!inputEnabled || !frameRef}
            onPress={(event) => {
              const fraction = computerRelayTapFraction(
                { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY },
                box.current,
                view.aspect
              )
              if (fraction && frameRef) {
                void send({ type: 'tap', ...fraction, frame: frameRef })
              }
            }}
          >
            <Image source={{ uri: view.uri }} style={styles.fill} resizeMode="contain" />
          </Pressable>
        ) : view.kind === 'elements' ? (
          <MobileComputerRelayElementList
            view={view}
            enabled={computerRelayElementsEnabled(control)}
            onSend={send}
          />
        ) : (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderTitle}>{view.title}</Text>
            {view.body ? <Text style={styles.placeholderBody}>{view.body}</Text> : null}
          </View>
        )}
      </View>
      {notice ? (
        <Text style={styles.note} onPress={() => setNotice(null)}>
          {notice}
        </Text>
      ) : null}
      {view.kind === 'elements' ? null : (
        <View style={[styles.inputBar, !inputEnabled && styles.disabled]}>
          <View style={styles.field}>
            <TextInput
              style={styles.input}
              value={text}
              editable={inputEnabled}
              onChangeText={setText}
              placeholder={computerRelayInputHint(control, cast)}
              placeholderTextColor={colors.textMuted}
              secureTextEntry={view.kind === 'frame' && view.secureFocus}
              autoCorrect={false}
              autoCapitalize="none"
            />
            <Pressable
              accessibilityRole="button"
              disabled={!inputEnabled || text.length === 0}
              style={styles.send}
              onPress={() => {
                const value = text
                setText('')
                void send({ type: 'text', text: value })
              }}
            >
              <Text style={styles.sendText}>送る</Text>
            </Pressable>
          </View>
          <View style={styles.keys}>
            {KEYS.filter((entry) => computerRelayKeyAllowed(entry.key, view)).map((entry) => (
              <Pressable
                key={entry.key}
                disabled={!inputEnabled}
                style={styles.key}
                onPress={() => void send({ type: 'key', key: entry.key })}
              >
                <Text style={styles.keyText}>{entry.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bgBase },
  top: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  title: { color: colors.textSecondary, fontSize: 12 },
  note: {
    color: colors.textSecondary,
    backgroundColor: colors.bgRaised,
    fontSize: 11.5,
    paddingHorizontal: spacing.md,
    paddingVertical: 5
  },
  warn: { color: '#fcd34d' },
  page: { flex: 1, backgroundColor: '#0b0b0b' },
  fill: { flex: 1, width: '100%', height: '100%' },
  placeholder: {
    margin: spacing.md,
    padding: spacing.md,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    gap: 4
  },
  placeholderTitle: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  placeholderBody: { color: colors.textSecondary, fontSize: 13, lineHeight: 20 },
  inputBar: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel,
    padding: 10,
    gap: 7
  },
  disabled: { opacity: 0.4 },
  field: { flexDirection: 'row', gap: 6 },
  input: {
    flex: 1,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    color: colors.textPrimary,
    fontSize: 14
  },
  send: {
    backgroundColor: colors.accentBlue,
    borderRadius: radii.button,
    paddingHorizontal: 14,
    justifyContent: 'center'
  },
  sendText: { color: colors.onAccent, fontWeight: '600', fontSize: 13 },
  keys: { flexDirection: 'row', gap: 5 },
  key: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 6,
    paddingVertical: 5
  },
  keyText: { color: colors.textSecondary, fontSize: 12 }
})
