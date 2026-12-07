import { useCallback, useEffect, useState } from 'react'
import { AppState, Text, View } from 'react-native'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { deviceAgentNative } from './device-agent-client'
import { Action, Card, InfoRow, styles } from './device-agent-controls'
import {
  phoneControlNative,
  phoneControlToken,
  phoneToolInstallCommand,
  type PhoneControlStatus
} from './phone-control-client'

const actionNames: Record<string, string> = {
  tap: 'タップ',
  type: '入力',
  scroll: 'スクロール',
  swipe: 'スワイプ',
  back: '戻る',
  home: 'ホーム',
  recents: '最近のアプリ',
  launch: 'アプリ起動'
}
const resultNames: Record<string, string> = {
  done: '実行',
  failed: '失敗',
  rejected: '拒否',
  timeout: '時間切れ（拒否）',
  refused_needs_owner: 'ご自身の操作が必要',
  refused_password: 'パスワード欄のため拒否'
}

function readStatus(): PhoneControlStatus | null {
  try {
    return phoneControlNative?.status() ?? null
  } catch {
    return null
  }
}

function clock(time: number): string {
  const date = new Date(time)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function PhoneControlCard() {
  const clipboard = useClipboardWriter()
  const [status, setStatus] = useState<PhoneControlStatus | null>(readStatus)
  const [notice, setNotice] = useState('')
  const refresh = useCallback(() => setStatus(readStatus()), [])
  useEffect(() => {
    if (!phoneControlNative) {
      return
    }
    // The accessibility service reads the token natively, so hand it over whenever the card mounts.
    void phoneControlToken()
      .then((token) => phoneControlNative?.setToken(token))
      .catch(() => setNotice('認証情報を用意できませんでした。画面を開き直してください。'))
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh()
      }
    })
    const timer = setInterval(refresh, 5000)
    return () => {
      subscription.remove()
      clearInterval(timer)
    }
  }, [refresh])
  const copyCommand = async () => {
    try {
      const script = await deviceAgentNative?.asset('orchimera-phone-mcp.py')
      if (!script) {
        throw new Error('missing script')
      }
      const token = await phoneControlToken()
      phoneControlNative?.setToken(token)
      await clipboard.writeText(phoneToolInstallCommand(script, token))
      setNotice(
        'コピーしました。Termuxに貼り付けて実行してください。認証情報が入っているので、貼り付けたら別の文字をコピーしてクリップボードを上書きしてください。'
      )
    } catch {
      setNotice('コピーできませんでした。もう一度お試しください。')
    }
  }
  const available = !!phoneControlNative
  const enabled = status?.enabled === true
  return (
    <Card title="AIにスマホを操作させる">
      <InfoRow
        label="ユーザー補助"
        value={!available ? 'このアプリでは使えません' : enabled ? 'オン' : 'オフ'}
      />
      <Text style={styles.text}>
        AIは画面の内容を自由に読めます。タップや入力などの操作は、毎回このスマホの画面に確認が出て、許可したときだけ実行されます。送信・購入・削除にあたる操作はAIからは実行されないので、ご自身で行ってください。
      </Text>
      {available && !enabled ? (
        <>
          <Action
            label="ユーザー補助の設定を開く"
            onPress={() => phoneControlNative?.openAccessibilitySettings()}
          />
          <Text style={styles.note}>
            一覧の「Orchimera
            AI操作」をオンにします。選べないときは、このアプリの「アプリ情報」右上のメニューから「制限付き設定を許可」を選んでください。
          </Text>
        </>
      ) : null}
      <Action
        label="AIに道具を登録するコマンドをコピー"
        disabled={!available || !deviceAgentNative}
        onPress={() => void copyCommand()}
      />
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.note}>
          {notice}
        </Text>
      ) : null}
      {status?.log.length ? (
        <View style={styles.stepBody}>
          <Text style={styles.note}>直近の操作</Text>
          {status.log.map((entry) => (
            <InfoRow
              key={`${entry.time}-${entry.action}-${entry.target}`}
              label={clock(entry.time)}
              value={`${actionNames[entry.action] ?? entry.action} ${entry.target} — ${resultNames[entry.result] ?? entry.result}`}
            />
          ))}
        </View>
      ) : null}
    </Card>
  )
}
