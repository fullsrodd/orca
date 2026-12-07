import { File } from 'expo-file-system'
import * as DocumentPicker from 'expo-document-picker'
import { useState } from 'react'
import { Alert, Text, TextInput, View } from 'react-native'
import { colors } from '../theme/hub-theme'
import { deviceRequest, planSchema, type DeviceAgentRequestBody } from './device-agent-client'
import { Action, Card, styles } from './device-agent-controls'

export function DeviceAgentFiles({
  busy,
  connected,
  run,
  refresh,
  reviewProposal,
  result,
  setResult
}: {
  busy: boolean
  connected: boolean
  run: (work: () => Promise<unknown>) => Promise<void>
  refresh: () => Promise<void>
  reviewProposal: (operation: 'plan', body: DeviceAgentRequestBody) => void
  result: string
  setResult: (value: string) => void
}) {
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const importSharedText = () =>
    void run(async () => {
      const picked = await DocumentPicker.getDocumentAsync({
        type: 'text/*',
        multiple: false,
        copyToCacheDirectory: true
      })
      if (picked.canceled) {
        return
      }
      const asset = picked.assets[0]
      const file = new File(asset.uri)
      try {
        if (file.size > 16384) {
          throw new Error('16 KiBまで選択できます')
        }
        const proposal = planSchema.parse(
          await deviceRequest('plan', {
            action: 'import',
            source: asset.name,
            content: await file.text()
          })
        )
        Alert.alert(
          '選んだファイルをコピー',
          `${asset.name} を ${proposal.scope} へコピーします。元のファイルは変更せず、LLMへ自動で送ることもありません（16 KiBまで）。`,
          [
            { text: 'キャンセル', style: 'cancel' },
            {
              text: 'コピー',
              onPress: () =>
                void run(async () => {
                  setResult(
                    JSON.stringify(
                      await deviceRequest('execute', { ticket: proposal.ticket, approved: true })
                    )
                  )
                  setSource(asset.name)
                  await refresh()
                })
            }
          ]
        )
      } finally {
        file.delete()
      }
    })
  return (
    <Card title="ファイル">
      <Text style={styles.text}>
        Termuxの作業フォルダ（~/orchimera-workspace）の中のファイルだけを扱えます。読めるのは64
        KiBまでで、移動先に同じ名前があるときは上書きしません。
      </Text>
      <Action
        label="共有テキストを選んで取り込む"
        disabled={busy || !connected}
        onPress={importSharedText}
      />
      <TextInput
        accessibilityLabel="作業フォルダ内の読取・移動元"
        placeholder="対象のファイル（例: memo.txt）"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        value={source}
        onChangeText={setSource}
        autoCapitalize="none"
      />
      <TextInput
        accessibilityLabel="作業フォルダ内の移動先"
        placeholder="移動先（例: archive/memo.txt）"
        placeholderTextColor={colors.textMuted}
        style={styles.input}
        value={target}
        onChangeText={setTarget}
        autoCapitalize="none"
      />
      <View style={styles.row}>
        <Action
          label="一覧を確認"
          disabled={busy || !connected}
          onPress={() => reviewProposal('plan', { action: 'list' })}
        />
        <Action
          label="ファイルを読む"
          disabled={busy || !connected || !source}
          onPress={() => reviewProposal('plan', { action: 'read', source })}
        />
        <Action
          label="移動内容を確認"
          disabled={busy || !connected || !source || !target}
          onPress={() => reviewProposal('plan', { action: 'move', source, target })}
        />
      </View>
      {result ? (
        <Text selectable style={styles.output}>
          {result}
        </Text>
      ) : null}
    </Card>
  )
}
