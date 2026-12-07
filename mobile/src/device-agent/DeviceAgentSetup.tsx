import { useState } from 'react'
import { Text } from 'react-native'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { deviceAgentNative } from './device-agent-client'
import { Action, Card, Step, styles } from './device-agent-controls'

export function DeviceAgentSetup({
  busy,
  onOpenPermissions,
  onLaunch
}: {
  busy: boolean
  onOpenPermissions: () => void
  onLaunch: () => void
}) {
  const clipboard = useClipboardWriter()
  const [notice, setNotice] = useState('')
  const enabled = !!deviceAgentNative
  const copySetup = async () => {
    try {
      const script = await deviceAgentNative?.setupScript()
      if (!script) {
        throw new Error('missing script')
      }
      await clipboard.writeText(
        `mkdir -p ~/.local/share/orchimera\nchmod 700 ~/.local/share/orchimera\n(umask 077; cat > ~/.local/share/orchimera/local_agent.py <<'ORCHIMERA_DEVICE_SCRIPT'\n${script}\nORCHIMERA_DEVICE_SCRIPT\n)\n`
      )
      setNotice('コピーしました。Termuxに貼り付けて実行してください。')
    } catch {
      setNotice('コピーできませんでした。もう一度お試しください。')
    }
  }
  return (
    <Card title="はじめに（最初の1回だけ）">
      <Step index={1}>
        <Text style={styles.text}>Termuxアプリを入れて開き、次のコマンドを実行します。</Text>
        <Text selectable style={styles.output}>
          pkg install python
        </Text>
      </Step>
      <Step index={2}>
        <Text style={styles.text}>
          連携用のスクリプトを保存するコマンドをコピーし、Termuxに貼り付けて実行します。保存するだけで、LLMの起動や権限の変更はしません。
        </Text>
        <Action label="設定コマンドをコピー" disabled={!enabled} onPress={() => void copySetup()} />
        {notice ? (
          <Text accessibilityLiveRegion="polite" style={styles.note}>
            {notice}
          </Text>
        ) : null}
      </Step>
      <Step index={3}>
        <Text style={styles.text}>
          このアプリの「アプリ情報」で、Termuxのコマンド実行を許可します。
        </Text>
        <Action
          label="連携権限の設定画面を開く"
          disabled={!enabled || busy}
          onPress={onOpenPermissions}
        />
      </Step>
      <Step index={4}>
        <Text style={styles.text}>
          Termuxの設定ファイル ~/.termux/termux.properties に次の1行を追加します。
        </Text>
        <Text selectable style={styles.output}>
          allow-external-apps=true
        </Text>
      </Step>
      <Step index={5}>
        <Text style={styles.text}>準備ができたら連携を起動します。</Text>
        <Action label="Termux連携を起動" disabled={!enabled || busy} onPress={onLaunch} />
      </Step>
    </Card>
  )
}

export function DeviceAgentModelGuide() {
  return (
    <Card title="使うLLMの準備">
      <Text style={styles.text}>
        端末内で動かす場合: ~/.local/bin/llama-cli とモデルファイル
        ~/.local/share/orchimera/model.gguf を自分で置きます。
      </Text>
      <Text style={styles.text}>
        クラウドのAPIを使う場合: ~/.local/share/orchimera/ に cloud.json（endpoint と model）と
        cloud.key（APIキー）を置き、chmod 600 cloud.json cloud.key を実行します。
      </Text>
      <Text style={styles.note}>
        APIキーはこの画面に貼り付けないでください。モデルやAPIキーを自動で取得することはありません。
      </Text>
    </Card>
  )
}
