import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { z } from 'zod'
import type { ComputerRelayInputParams } from '../../../src/shared/orchimera/computer-relay-params'
import { colors, radii, spacing } from '../theme/hub-theme'
import {
  COMPUTER_RELAY_LOCKED_COPY,
  computerRelayElementRowPressable,
  type MobileComputerRelayElementRow,
  type MobileComputerRelayView
} from './mobile-computer-relay-model'

type ElementInput = Extract<z.input<typeof ComputerRelayInputParams>['input'], { type: 'element' }>
type FieldRow = Extract<MobileComputerRelayElementRow, { kind: 'field' }>

type Props = {
  view: Extract<MobileComputerRelayView, { kind: 'elements' }>
  enabled: boolean
  /** Resolves true when the host took the action. */
  onSend: (input: ElementInput) => Promise<boolean>
}

const LOCK_TONE = { border: 'rgba(245,158,11,0.5)', text: '#fcd34d' } as const

/** The handed-over app as a list of its buttons and fields, for a locked Mac. */
export function MobileComputerRelayElementList({ view, enabled, onSend }: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const focusedKey = useRef<string | null>(null)
  // Token each sent draft went out under; the draft yields to the host once it reflects the send.
  const sentUnder = useRef(new Map<string, string>())

  const fields = new Map<string, FieldRow>()
  for (const section of view.sections) {
    for (const row of section.rows) {
      if (row.kind === 'field') {
        fields.set(row.key, row)
      }
    }
  }

  useEffect(() => {
    const settled = [...sentUnder.current].filter(
      ([key, token]) =>
        key !== focusedKey.current &&
        (token !== view.token || fields.get(key)?.value === drafts[key])
    )
    if (settled.length === 0) {
      return
    }
    for (const [key] of settled) {
      sentUnder.current.delete(key)
    }
    setDrafts((current) => {
      const next = { ...current }
      for (const [key] of settled) {
        delete next[key]
      }
      return next
    })
  })

  if (!view.operable) {
    return (
      <View style={styles.placeholder}>
        <Text style={styles.placeholderTitle}>{COMPUTER_RELAY_LOCKED_COPY.unavailableTitle}</Text>
        <Text style={styles.placeholderBody}>{COMPUTER_RELAY_LOCKED_COPY.unavailableBody}</Text>
      </View>
    )
  }

  const run = async (key: string, input: ElementInput): Promise<boolean> => {
    setBusyKey(key)
    const accepted = await onSend(input)
    setBusyKey(null)
    return accepted
  }

  const setDraft = (key: string, value: string): void =>
    setDrafts((current) => ({ ...current, [key]: value }))

  const submit = async (row: FieldRow): Promise<void> => {
    const value = drafts[row.key] ?? row.value
    const accepted = await run(row.key, {
      type: 'element',
      token: view.token,
      ref: row.ref,
      action: 'setValue',
      value
    })
    if (row.secure) {
      // A password never outlives its send, accepted or not.
      setDrafts((current) => {
        const next = { ...current }
        delete next[row.key]
        return next
      })
    } else if (accepted) {
      sentUnder.current.set(row.key, view.token)
    }
  }

  const renderRow = (row: MobileComputerRelayElementRow) => {
    const busy = busyKey === row.key
    switch (row.kind) {
      case 'text':
        return (
          <Text key={row.key} style={styles.text}>
            {row.text}
          </Text>
        )
      case 'button': {
        const pressable = enabled && computerRelayElementRowPressable(row) && !busy
        return (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityState={{ disabled: !pressable, busy }}
            disabled={!pressable}
            style={({ pressed }) => [
              styles.button,
              pressed && styles.pressed,
              !pressable && styles.disabled
            ]}
            onPress={() =>
              void run(row.key, {
                type: 'element',
                token: view.token,
                ref: row.ref,
                action: 'press'
              })
            }
          >
            <Text style={styles.buttonText}>{row.label}</Text>
          </Pressable>
        )
      }
      case 'toggle': {
        const pressable = enabled && computerRelayElementRowPressable(row) && !busy
        return (
          <Pressable
            key={row.key}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: row.checked, disabled: !pressable, busy }}
            disabled={!pressable}
            style={({ pressed }) => [
              styles.toggle,
              pressed && styles.pressed,
              !pressable && styles.disabled
            ]}
            onPress={() =>
              void run(row.key, {
                type: 'element',
                token: view.token,
                ref: row.ref,
                action: 'press'
              })
            }
          >
            <View style={[styles.box, row.checked && styles.boxChecked]}>
              {row.checked ? <Text style={styles.check}>✓</Text> : null}
            </View>
            <Text style={styles.toggleText}>{row.label}</Text>
          </Pressable>
        )
      }
      case 'field': {
        const editable = enabled && row.enabled && !busy
        const draft = drafts[row.key]
        const canSubmit =
          editable &&
          (row.secure ? (draft ?? '').length > 0 : draft !== undefined && draft !== row.value)
        return (
          <View key={row.key} style={[styles.fieldRow, !row.enabled && styles.disabled]}>
            <Text style={styles.fieldLabel}>{row.label}</Text>
            <View style={styles.fieldLine}>
              <TextInput
                style={styles.input}
                value={draft ?? row.value}
                editable={editable}
                accessibilityLabel={row.label}
                secureTextEntry={row.secure}
                autoCorrect={false}
                autoComplete={row.secure ? 'off' : undefined}
                autoCapitalize="none"
                onFocus={() => {
                  focusedKey.current = row.key
                  if (drafts[row.key] === undefined && !row.secure) {
                    setDraft(row.key, row.value)
                  }
                }}
                onBlur={() => {
                  focusedKey.current = null
                }}
                onChangeText={(value) => setDraft(row.key, value)}
                onSubmitEditing={() => {
                  if (canSubmit) {
                    void submit(row)
                  }
                }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${row.label}に入れる`}
                disabled={!canSubmit}
                style={({ pressed }) => [
                  styles.put,
                  pressed && styles.pressed,
                  !canSubmit && styles.disabled
                ]}
                onPress={() => void submit(row)}
              >
                <Text style={styles.putText}>入れる</Text>
              </Pressable>
            </View>
          </View>
        )
      }
    }
  }

  // Adjacent buttons share a line, as in the app's own dialog (〈キャンセル〉〈ログイン〉).
  const renderRows = (rows: readonly MobileComputerRelayElementRow[]) => {
    const out: ReturnType<typeof renderRow>[] = []
    for (let index = 0; index < rows.length;) {
      const row = rows[index]
      if (row?.kind !== 'button') {
        if (row) {
          out.push(renderRow(row))
        }
        index += 1
        continue
      }
      let end = index
      while (rows[end]?.kind === 'button') {
        end += 1
      }
      out.push(
        <View key={`buttons:${row.key}`} style={styles.buttons}>
          {rows.slice(index, end).map(renderRow)}
        </View>
      )
      index = end
    }
    return out
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.lockNote} accessibilityRole="summary">
        <Text style={styles.lockText}>{COMPUTER_RELAY_LOCKED_COPY.elementsNote}</Text>
        {view.captureTrying ? (
          <Text style={styles.captureText}>{COMPUTER_RELAY_LOCKED_COPY.captureTrying}</Text>
        ) : null}
      </View>
      {view.windowTitle ? (
        <Text style={styles.windowTitle} numberOfLines={1}>
          {view.windowTitle}
        </Text>
      ) : null}
      {view.sections.map((section) => (
        <View key={section.key} style={styles.section}>
          {section.title ? (
            <Text style={styles.sectionTitle} accessibilityRole="header">
              {section.title}
            </Text>
          ) : null}
          {section.rows.length > 0 ? (
            <View style={styles.card}>{renderRows(section.rows)}</View>
          ) : null}
        </View>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: spacing.md, gap: spacing.md },
  lockNote: {
    borderWidth: 1,
    borderColor: LOCK_TONE.border,
    borderRadius: radii.row,
    backgroundColor: colors.bgRaised,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 3
  },
  lockText: { color: LOCK_TONE.text, fontSize: 12.5, lineHeight: 19 },
  captureText: { color: colors.textMuted, fontSize: 11.5, lineHeight: 17 },
  windowTitle: { color: colors.textMuted, fontSize: 11.5 },
  section: { gap: 6 },
  sectionTitle: { color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
  card: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: 10,
    backgroundColor: colors.bgPanel,
    padding: spacing.md,
    gap: 10
  },
  text: { color: colors.textSecondary, fontSize: 13, lineHeight: 19 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  button: {
    flexGrow: 1,
    flexBasis: '40%',
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.button,
    paddingVertical: 10,
    paddingHorizontal: spacing.sm,
    alignItems: 'center'
  },
  buttonText: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  box: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center'
  },
  boxChecked: { backgroundColor: colors.accentBlue, borderColor: colors.accentBlue },
  check: { color: colors.onAccent, fontSize: 13, fontWeight: '700', lineHeight: 16 },
  toggleText: { flex: 1, color: colors.textPrimary, fontSize: 14 },
  fieldRow: { gap: 4 },
  fieldLabel: { color: colors.textSecondary, fontSize: 12 },
  fieldLine: { flexDirection: 'row', gap: 6 },
  input: {
    flex: 1,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.input,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: colors.textPrimary,
    fontSize: 14
  },
  put: {
    backgroundColor: colors.accentBlue,
    borderRadius: radii.button,
    paddingHorizontal: 14,
    justifyContent: 'center'
  },
  putText: { color: colors.onAccent, fontWeight: '600', fontSize: 13 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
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
  placeholderBody: { color: colors.textSecondary, fontSize: 13, lineHeight: 20 }
})
