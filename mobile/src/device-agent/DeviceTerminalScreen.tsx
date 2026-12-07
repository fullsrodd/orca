import { DeviceAgentFiles } from './DeviceAgentFiles'
import { DeviceAgentLauncher } from './DeviceAgentLauncher'
import { PhoneControlCard } from './PhoneControlCard'
import { DeviceAgentModelGuide, DeviceAgentSetup } from './DeviceAgentSetup'
import { useCallback, useEffect, useState } from 'react'
import { Alert, AppState, Text, TextInput, View } from 'react-native'
import { HubScreenFrame as MobileSettingsFrame } from '../orchimera/HubScreenFrame'
import { colors } from '../theme/hub-theme'
import { Action, Card, InfoRow, styles, statusLabels, actionLabels } from './device-agent-controls'
import {
  deviceAgentNative,
  deviceRequest,
  pairingToken,
  parseSnapshot,
  planSchema,
  type Snapshot,
  type DeviceAgentRequestBody
} from './device-agent-client'

export default function DeviceTerminalScreen() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [mode, setMode] = useState<'local' | 'cloud'>('local')
  const [input, setInput] = useState('')
  const [notice, setNotice] = useState('未接続です。下の「はじめに」の手順で準備してください。')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const enabled = !!deviceAgentNative
  const info = enabled ? deviceAgentNative?.deviceInfo() : null
  const refresh = useCallback(async () => {
    const next = parseSnapshot(await deviceRequest('snapshot'))
    setSnapshot(next)
    setNotice('接続済み')
  }, [])
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
    } catch {
      setSnapshot(null)
      setNotice(
        '接続を確認できません。処理が止まったとは限らないので、Termuxを確認してから「再接続・状態を確認」を押してください。'
      )
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!enabled) {
      return
    }
    let disposed = false
    let pending = false
    const poll = async () => {
      if (disposed || pending || AppState.currentState !== 'active') {
        return
      }
      pending = true
      try {
        const next = parseSnapshot(await deviceRequest('snapshot'))
        if (!disposed) {
          setSnapshot(next)
          setNotice('接続済み')
        }
      } catch {
        if (!disposed) {
          setSnapshot(null)
          setNotice('未接続（状態未確認）。Termuxを確認するか、再接続してください。')
        }
      } finally {
        pending = false
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), 2000)
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void poll()
      }
    })
    return () => {
      disposed = true
      clearInterval(timer)
      subscription.remove()
    }
  }, [enabled])
  const confirmStart = () =>
    Alert.alert(
      'スマホ本体でLLMを起動',
      mode === 'cloud'
        ? `送信先: ${snapshot?.provider?.endpoint ?? '未設定'}\nモデル: ${snapshot?.provider?.model ?? '未設定'}\n入力した文を、設定したAPIへ送ります。API利用料がかかる場合があります。キーはTermux内のファイルを使います。ファイルの自動送信や自動操作はしません。`
        : '端末内のllama.cppと、自分で置いたモデルを起動します。メモリと電池を使います。ファイル操作は毎回別に確認します。',
      [
        { text: 'キャンセル', style: 'cancel' },
        {
          text: 'この範囲で起動',
          onPress: () =>
            void run(async () => {
              await deviceRequest('start', {
                mode,
                approved: true,
                externalTransferApproved: mode === 'cloud',
                endpoint: snapshot?.provider?.endpoint,
                model: snapshot?.provider?.model
              })
              await refresh()
            })
        }
      ]
    )
  const reviewProposal = (operation: 'plan' | 'proposal', body: DeviceAgentRequestBody = {}) =>
    void run(async () => {
      const proposal = planSchema.parse(await deviceRequest(operation, body))
      Alert.alert(
        'この操作だけ許可',
        `操作: ${actionLabels[proposal.plan.action]}\n対象: ${proposal.plan.source ?? '.'}${proposal.plan.target ? ` → ${proposal.plan.target}` : ''}\n範囲: ${proposal.scope}\n\n60秒以内に許可してください。読んだ内容をLLMへ自動で送ることはありません。`,
        [
          { text: 'キャンセル', style: 'cancel' },
          {
            text: '許可して実行',
            onPress: () =>
              void run(async () => {
                setResult(
                  JSON.stringify(
                    await deviceRequest('execute', { ticket: proposal.ticket, approved: true }),
                    null,
                    2
                  )
                )
                await refresh()
              })
          }
        ]
      )
    })
  const openPermissions = () =>
    Alert.alert('アプリ情報を開く', '許可・取り消しはAndroidの画面で自分で行います。', [
      { text: 'キャンセル', style: 'cancel' },
      { text: '開く', onPress: () => deviceAgentNative?.openOwnerSettings() }
    ])
  const confirmLaunch = () =>
    Alert.alert(
      'Termux連携を起動',
      'Pythonと連携スクリプトをTermuxに置き、コマンド実行の許可と allow-external-apps を設定してから起動してください。この連携はTermuxの権限全体を使います。',
      [
        { text: 'キャンセル', style: 'cancel' },
        {
          text: '起動',
          onPress: () =>
            void run(async () => {
              await deviceAgentNative?.launch(await pairingToken())
              setNotice('起動を依頼しました。接続が確認できるまでお待ちください。')
            })
        }
      ]
    )
  const live = snapshot?.status === 'live'
  const runningMode =
    snapshot?.status === 'unverifiable'
      ? '確認できません'
      : snapshot?.mode === 'cloud'
        ? `クラウド ${snapshot.sessionProvider?.endpoint ?? ''}`
        : snapshot?.mode === 'local'
          ? '端末内'
          : 'なし'
  const output =
    snapshot?.output
      .split('')
      .filter((c) => c === '\n' || c === '\t' || (c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127))
      .join('') || 'LLMの出力はここに表示されます。'
  return (
    <MobileSettingsFrame title="スマホ本体ターミナル">
      <View style={styles.section}>
        <Card>
          <InfoRow label="接続" value={notice} />
          <InfoRow
            label="LLM"
            value={`${snapshot ? statusLabels[snapshot.status] : '未確認'}${
              snapshot?.exitCode != null ? `（終了コード ${snapshot.exitCode}）` : ''
            }`}
          />
          <InfoRow
            label="端末"
            value={
              info
                ? `${info.manufacturer} ${info.model} / Android ${info.android}`
                : 'Androidアプリでのみ使えます'
            }
          />
          <Text accessibilityLiveRegion="polite" style={styles.note}>
            接続先PCのターミナルとは別に、このスマホのTermuxの中で動きます。触れるのは{' '}
            {snapshot?.scope ?? 'Termuxの ~/orchimera-workspace'}{' '}
            だけで、画面操作・健康データ・他のアプリのデータにはアクセスしません。
          </Text>
          <Action
            label="再接続・状態を確認"
            disabled={!enabled || busy}
            onPress={() => void run(refresh)}
          />
        </Card>

        {!snapshot ? (
          <>
            <DeviceAgentSetup
              busy={busy}
              onOpenPermissions={openPermissions}
              onLaunch={confirmLaunch}
            />
            <DeviceAgentModelGuide />
          </>
        ) : null}

        <DeviceAgentLauncher busy={busy} />
        <PhoneControlCard />

        <Card title="LLMを動かす">
          <Text style={styles.text}>どちらで動かすか選んでから起動します。</Text>
          <View style={styles.row}>
            <Action
              label="端末内推論を選択"
              selected={mode === 'local'}
              disabled={busy || live}
              onPress={() => setMode('local')}
            />
            <Action
              label="クラウド推論を選択"
              selected={mode === 'cloud'}
              disabled={busy || live}
              onPress={() => setMode('cloud')}
            />
          </View>
          <Text style={styles.note}>
            {mode === 'local'
              ? '端末内: このスマホの llama.cpp で動かします。外部には送りません。'
              : 'クラウド: 入力した文を設定したAPIへ送ります。利用料がかかる場合があります。'}
          </Text>
          <InfoRow label="実行中" value={runningMode} />
          <View style={styles.row}>
            <Action
              label="選択したLLMを起動"
              disabled={
                busy ||
                !snapshot ||
                live ||
                snapshot.status === 'unverifiable' ||
                (mode === 'cloud' && !snapshot.provider)
              }
              onPress={confirmStart}
            />
            <Action
              label="LLMプロセスを停止"
              disabled={busy || !live}
              onPress={() =>
                void run(async () => {
                  setSnapshot(
                    parseSnapshot(await deviceRequest('stop', { generation: snapshot?.generation }))
                  )
                })
              }
            />
          </View>
          <Text selectable style={styles.output}>
            {output}
          </Text>
          <TextInput
            accessibilityLabel="LLMへの入力"
            placeholder="LLMへの入力"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            value={input}
            onChangeText={setInput}
            maxLength={1000}
            multiline
          />
          <Action
            label="入力を送る"
            disabled={busy || !input || !live}
            onPress={() =>
              void run(async () => {
                await deviceRequest('input', {
                  generation: snapshot?.generation,
                  text: input + '\n'
                })
                setInput('')
              })
            }
          />
          <Action
            label="LLMの操作案を確認"
            disabled={busy || !snapshot}
            onPress={() => reviewProposal('proposal')}
          />
          <Text style={styles.note}>
            LLMが提案したファイル操作は、内容を確認して許可したときだけ実行されます。
          </Text>
        </Card>

        <DeviceAgentFiles
          busy={busy}
          connected={!!snapshot}
          run={run}
          refresh={refresh}
          reviewProposal={reviewProposal}
          result={result}
          setResult={setResult}
        />

        <Card title="操作の記録">
          <Text style={styles.note}>入力した文やAPIキーは記録しません。</Text>
          <Text selectable style={styles.text}>
            {snapshot?.audit.length
              ? snapshot.audit
                  .map(
                    (item) =>
                      `${new Date(item.time * 1000).toLocaleTimeString()} ${item.action} ${item.target} ${item.result}`
                  )
                  .join('\n')
              : 'まだ記録はありません。'}
          </Text>
        </Card>

        <Action
          label="Android設定アプリを開く"
          disabled={!enabled || busy}
          onPress={() =>
            Alert.alert('Androidの設定を開く', '設定の変更は自分で行います。', [
              { text: 'キャンセル', style: 'cancel' },
              { text: '開く', onPress: () => deviceAgentNative?.openDeviceSettings() }
            ])
          }
        />
        <Text style={styles.note}>
          この画面を閉じても、Termuxの処理は続くことがあります。スマホの再起動後に自動で再開することはありません。画面に戻ったときに状態を確認します。
        </Text>
      </View>
    </MobileSettingsFrame>
  )
}
