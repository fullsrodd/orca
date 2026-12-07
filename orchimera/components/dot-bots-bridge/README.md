# dot Bots bridge

現行Orchimeraの `⌥Space` クイック質問とdot音声通話を、本家OrcaのBot `dot`へつなぐ独立部品です。Orca本体やBot DBにはパッチを当てません。

## 部品

- `orca-runtime-client.mjs`: 本家公開RPC `bots.list` / `bots.chat.open` / `agentSession.history` / `agentSession.send` をruntime socket経由で使うBot通信。既存Home Chatは`bots.list`の`chatSessionId`を使い、送信は`agentSession.send`のsubmission receiptで記録を確認します。
- `quick-ask-state.mjs`: 空入力、二重送信、失敗を扱うUI非依存状態機械。
- `macos/DotQuickAsk.swift`: macOS専用の小さい非アクティブパネル。`⌥Space`で開閉し、送信待ちなら同じキーでRPCクライアントプロセスを止めます。`Esc`で閉じます。
- `macos/run-quick-ask.sh`: `*.noindex`の一時バイナリだけで起動し、終了時に削除します。常駐登録はしません。
- `voice-bridge-adapter.mjs`: 既存voice-bridgeの `DotLink` / `AgentAdapter` 契約へ合わせたアダプタ。
- `bot-context.mjs`: Botの公式ホーム `~/.orca/bots/<folder>/SOUL.md` と `MEMORY.md`、公開RPC `agentSession.history` が返すHome Chat直近会話を読み取り専用で通話コンテキストにします。
- `voice-frames.mjs`: 既存voice-bridgeのWebSocketフレーム検証。

## 安全境界

- Bot DBを直接読み書きしません。
- Botへの送信は公開runtime RPCだけです。
- SOUL/MEMORYは読み取り専用で、テストは一時ホームのfixtureだけを読みます。
- voice-bridgeのtoken、音声、ユーザー固有の人格や記憶を保存しません。
- LaunchAgentやログイン項目へ登録しません。
- macOS以外ではクイック質問UIをunsupportedとして終了します。
- `.app`は作りません。非表示プローブは一時的な`*.noindex`ディレクトリへ単一バイナリを作ります。

## voice-bridgeへの組み込み

既存voice-bridgeの起動側で、現在の`DotAdapter`の代わりに`OrcaBotVoiceAdapter`を`dot` targetとして登録します。既存のWebRTC/音声・アバター資産はそのまま使い、新規生成しません。

```js
import { OrcaBotVoiceAdapter } from '/path/to/components/dot-bots-bridge/voice-bridge-adapter.mjs'

const dot = new OrcaBotVoiceAdapter({ botName: 'dot' })
```

Botホーム名は `bots.list` の公開結果から取得します。古いOrcaがfolderを返さない場合だけ、Bot作成時に割り当てられた `botFolder` を明示します。常駐登録と本番差し替えはこの部品には含めません。

## focused test

```sh
node --test tests/dot-bots-bridge/*.test.mjs
sh components/dot-bots-bridge/macos/build-hidden-probe.sh "$TMPDIR/orchimera-dot-quick-ask.noindex"
```

手動起動は `components/dot-bots-bridge/macos/run-quick-ask.sh`。終了するまでだけ `⌥Space` を登録します。
