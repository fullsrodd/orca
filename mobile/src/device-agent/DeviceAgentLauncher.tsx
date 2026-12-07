import { useState } from 'react'
import { Alert, Text, View } from 'react-native'
import { deviceAgentNative } from './device-agent-client'
import { Action, Card, styles } from './device-agent-controls'

const AGENTS = {
  claude: { label: 'Claude Code', command: 'claude' },
  codex: { label: 'Codex', command: 'codex' }
} as const

export function agentLaunchScript(command: string): string {
  return [
    'mkdir -p ~/orchimera-workspace && cd ~/orchimera-workspace',
    `if [ -x ~/.local/bin/${command} ]; then exec ~/.local/bin/${command}; fi`,
    'echo "まだ入っていません。Orchimeraアプリの「AIを入れる・更新する」を先に押してください。"',
    'read -r -p "Enterで閉じます" _'
  ].join('\n')
}

export function agentInstallScript(proxy: string, installer: string): string {
  return [
    'set -e',
    'mkdir -p ~/.local/share/orchimera && chmod 700 ~/.local/share/orchimera',
    "cat > ~/.local/share/orchimera/net_proxy.py <<'ORCHIMERA_NET_PROXY'",
    proxy.trimEnd(),
    'ORCHIMERA_NET_PROXY',
    "cat > ~/.local/share/orchimera/install_agents.sh <<'ORCHIMERA_INSTALL_AGENTS'",
    installer.trimEnd(),
    'ORCHIMERA_INSTALL_AGENTS',
    'bash ~/.local/share/orchimera/install_agents.sh || echo "途中で失敗しました。上のメッセージを確認してください。"',
    'read -r -p "Enterで閉じます" _'
  ].join('\n')
}

export function DeviceAgentLauncher({ busy }: { busy: boolean }) {
  const [notice, setNotice] = useState('')
  const enabled = !!deviceAgentNative
  const runInTermux = async (label: string, script: string) => {
    try {
      await deviceAgentNative?.runInTermux(label, script)
      setNotice('Termuxを開きました。')
    } catch {
      setNotice(
        'Termuxで実行できませんでした。上の「はじめに」の3と4（コマンド実行の許可と allow-external-apps）を済ませてください。'
      )
    }
  }
  const install = () =>
    Alert.alert(
      'AIを入れる・更新する',
      'Termuxで公式のClaude CodeとCodexをダウンロードして入れます（数百MB、数分かかります）。もう一度押すと最新版に更新します。',
      [
        { text: 'キャンセル', style: 'cancel' },
        {
          text: '入れる',
          onPress: () =>
            void (async () => {
              const [proxy, installer] = await Promise.all([
                deviceAgentNative?.asset('orchimera-net-proxy.py'),
                deviceAgentNative?.asset('orchimera-install-agents.sh')
              ])
              if (!proxy || !installer) {
                setNotice('導入用のスクリプトを読み込めませんでした。アプリを更新してください。')
                return
              }
              await runInTermux('Orchimera: AIを入れる', agentInstallScript(proxy, installer))
            })()
        }
      ]
    )
  return (
    <Card title="スマホだけでAIを使う">
      <Text style={styles.text}>
        Termuxの中で公式のClaude CodeとCodexを動かします。PCにつながっていなくても使えます。
      </Text>
      <Action label="AIを入れる・更新する" disabled={!enabled || busy} onPress={install} />
      <View style={styles.row}>
        {Object.values(AGENTS).map((agent) => (
          <Action
            key={agent.command}
            label={`${agent.label}を起動`}
            disabled={!enabled || busy}
            onPress={() => void runInTermux(agent.label, agentLaunchScript(agent.command))}
          />
        ))}
      </View>
      <Text style={styles.note}>
        初回はログインを求められます。表示されたURLを長押しして開き、Claude（またはChatGPT）のアカウントでログインしてください。作業フォルダは
        ~/orchimera-workspace です。
      </Text>
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.note}>
          {notice}
        </Text>
      ) : null}
    </Card>
  )
}
