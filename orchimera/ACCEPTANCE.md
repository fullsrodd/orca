# 純正Bots候補 受入表（upstream 72a8f69 基準）

この表は `/Users/furutanidaiki/orchimera-plugins/docs/ACCEPTANCE.md` の78行を、この候補ブランチでの状態に置き直したもの。旧表の「状態」は旧部品の記録で、この候補の合否ではない。

- 実操作合格: この候補を隔離HOME・隔離userData・非表示ウィンドウで起動し、元の入口から操作して結果を確認した（Claudeはリポジトリ同梱のstub。実LLMではない）。
- 部品導入済み: 候補にプラグインとして読み込まれ動いている。入口からの目的達成は未確認。
- 未移植: 候補に入っていない。host extension が必要なものはそう書く。
- 実機未確認・実データ未確認は合格に数えない。本番切替の条件は旧表と同じ（全必須行合格＋本人承認）。

検証環境: `orchimera/` に8プラグインを同梱。隔離起動は ORCHIMERA_HOME / ORCHIMERA_RUN_DIR / ORCHIMERA_LEGACY_USER_DATA で、旧userDataをAPFS clone元として読み取るが書き込まない。本人の `~/.orchimera`・TaskGod設定/token・Chrome登録は前後fingerprintを監視し、書き込まない。


## デスクトップ・会話

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 1 | Claude/Codexの会話を開き、送信・待ち行列・割り込み・画像・引用・巻き戻し・モデル選択・利用上限を見る | 本家native chat | 実操作合格（stub） | Bot・通常の構造化チャットで送信・返答・長文・再起動後の復元。作業中の追送が「キュー待ち」に入り「今すぐ送信」で送られる。停止でClaudeへinterrupt。モデル選択（Fable/Opus/Sonnet/Haiku）でset_model。2往復後「ここに巻き戻す」で後の発言が消え入力欄へ戻る。上限文で「セッションの上限に達しました。Orca は 23:00 に続けます」。添付ボタンの画像がサムネで送られClaudeにimageで届く。引用は#1a | 実機未確認 |
| 1a | 会話の選択引用（引用返信） | 純正 native chat「チャットに追加」 | 実操作合格（fixture） | Bot会話で範囲選択→「チャットに追加」→本文に「> 引用」付きで送信され、Claude入力に引用が届いた | 追加 |
| 2 | `/goal` とゴール表示 | 本家機能 | 実操作合格（stub） | 「/goal 請求書の自動送付を完成させる」がClaudeへ/goalとして届き、Claudeの「Goal set:」返答で入力欄上に「目標を設定済み」帯。帯のゴミ箱で「/goal clear」が送られ帯が消える。Codexのホスト側ゴールは未確認 | 実機未確認 |
| 3 | チャットを別ウィンドウで開き、メインと同じ操作をする | host extension（本体: `chatPopout:open` IPC・`chat-popout.html`・タブ右クリック） | 実操作合格（単独会話＋全会話、stub） | Bot「ホーム」の単独別窓で送信・同期を確認。ワークスペースカードの「全会話を別窓で開く」から、複製した本人データの端末会話4件を元の題名のタブ列で表示し、別タブへ切替後にその会話本文が出ること、候補再起動後に同じ全会話窓と4タブが復元されることを非表示CDPで確認。全会話窓からの送信は既存セッションを外部へ再接続しない制約のため未実施 | 未着手 |
| 4 | リンク・画像・動画・PDFを会話内で見る | 本家＋不足分 | 実操作合格（stub、本体拡張 09d816ba230） | 返答の画像は会話内に表示（本家）。リンクした動画は会話内で再生可能（orca-media、範囲読み）、PDFは先頭ページを描画（文字入りPDFで目視）。リンク押下の「ファイルを開く」で右ペインのPDFプレビュー・動画再生（本家）。https リンク表示 | 未着手 |
| 5 | 名前欄を最初のメッセージとして送る | host extension（作成ダイアログの送信処理に1関数） | 実操作合格（チャット型・端末型、stub） | 作成ダイアログに名前だけ入れて作成すると、チャット型では会話の最初のメッセージが「名前で頼むC」、端末型ではエージェントの起動引数に「名前で頼む端末」が渡った。自動命名・リンク付き・エージェント無しでは送らない。orchimera-workflowのフック版は、作成後フックが名前を渡さず純正の起動経路で発火しないため置換 | 部品済み |
| 6 | 「マージして片付ける」 | `orchimera-workflow` | 実操作合格（計画まで） | feat-a WSで ⌘Jパレット→計画が feat-a→main を特定（wt2 ID対応後）。結果はOS通知にも出すよう修正。実マージ・削除は対象外の設計 | 部品済み |
| 7 | OpenCodex/利用状況を truthful state で見る | `orchimera-workflow` | 実操作合格（読み取り） | 候補のステータスバーに本人の実OpenCodexの状態（接続中/不明）が出る。読み取りのみで設定は変更しない | 部品済み |
| 8 | 端末型チャットの送信確定・追送・編集再送・終了後の再開（端末型を既定に残すか） | 本体改変または本家構造化チャットへ寄せる（実装経路は本人判断） | 実操作合格（stub TUI） | 端末で起動したClaude（フックを実行するTUI代役）をチャット表示にして: 送信→端末に入り返答表示（送信確定）、作業中の追送→作業後に順に処理、送信済みの依頼の「編集して送り直す」（本体拡張 cf279684641、端末型だけ）で本文が入力欄に戻り追記して再送、`exit`で終了後に本家「チャットで続行」で同じ会話（--resume）が続き新しい依頼に返答。本物のClaude TUIでは未確認 | 未着手 |
| 9 | ソロ／チームの切替とチーム帯で人の対応が要る子を知る | 本体画面（実装経路は本人判断） | 実操作合格（stub） | 入力欄に「ソロ/チーム」切替（本体拡張 b7792d67fea）。チームを選ぶと「チーム · 次の送信で」になり、次の依頼が【チームオーケストレーション：統括を任せます】の指示（本家 orchestration worker-start を使う手順）で包まれてClaudeに届き、表示は「チーム」に戻る。戻すと【ソロに戻します】が付く。人の対応が要る子は本家Worker Dock（needs you）で表示 | 未着手 |
| 10 | スマホが端末を使用中の知らせとPCでの取り戻し、Codexデスクトップ会話の読み取り表示 | 本体画面（実装経路は本人判断） | 一部実操作（本家部品） | スマホが端末を使用中の帯「Your phone is in control」と「Take back」は本家 MobileDriverOverlay（スマホ経路で terminal.setDisplayMode auto は受理、表示の実確認は購読が要るため未確認）。Codexデスクトップ会話の読み取り: 隔離HOMEに originator「Codex Desktop」の記録を置き、AI金庫に会話として載り最初の依頼を読めることを確認 | 未着手 |
| 11 | サイドバー上部のお願い一覧・dot入口 | `orchimera-browser`＋本体サイドバー常設入口＋純正Bots | 実操作合格（常設入口・内蔵ブラウザhandoff） | サイドバーに「お願い」を常設し、押すと「AIからのお願い」パネルが開く。隔離状態の空表示と、handoffの「ログインしてください（試験）」が出て「開く」で対象作業場所へ移り、終了後に消えることを確認。下部のRequests表示も同じ一覧件数へ接続。Chrome・Macアプリ・承認待ち・未読返信を同じ入口へ統合する取得経路はfocused test合格。本物のChrome・Macアプリは未接続 | 未着手 |
| 12 | サイドバー/ボードのカード: 眠り区分・自動レーン移動・表示整理・状態区分の並び・プロジェクトのピン留め | 本体画面（実装経路は本人判断） | 一部実操作（本体拡張 4fbf2c3738e・015a82536a9、プラグイン f57fb0f748c） | 自動レーン: 作業開始でtodo→進行中、終了でレビュー中へ自動移動（orchimera-workflow、手動の位置は次の変化まで保持、完了は動かさない）。カード: プロジェクトを枠なし文字で表示、新カード表示（プライマリ札・重複ブランチ行なし・眠り印）を切替時の既定に。状態区分の並び（レビュー中→進行中→todo→独自→完了）を切替時に設定。プロジェクトのピン留め（メニュー・先頭へ・再起動後も保持）。眠り区分は本家の眠り印で代替（専用列は未移植） | 未着手 |
| 13 | ボードで子ワークスペースを親カードに畳む・系譜ごとに削除・登録パスの作業場所を削除させない | 本家部品（仮説）＋本体改変（SBR-06） | 一部実操作（本家） | 系譜の畳み・系譜ごと削除・入れ子確認は本家に部品あり（画面での削除実行は未確認）。登録パス＝別作業ツリーのプロジェクト行は本人の34プロジェクト中0件で、本家の本体が登録パスの削除を拒否するため消失は起きない。メニュー出し分けの移植はしていない | 未着手 |
| 14 | カードとエージェント行の印（共通台帳・AI社員）と作成元端末へのリンク | `orchimera-taskgod`＋純正BotsのAI社員記録＋本体画面 | 一部実操作（本体拡張 b4813581124・a6f4f9f5a59、印は実データ未確認） | 作成元端末へのリンクは既存確認どおり。カードへ、TaskGod overviewのworkspaceId対応を示す「台帳」と、担当AI社員BotのworkspaceId対応を示す「AI社員」バッジを元データに基づき追加。隔離TaskGodは旧設定cloneを読みlocalhostへ接続したが、返却データを空に固定し該当AI社員割当も無いため実バッジ表示は未確認。データ取得失敗時にカード自体を壊さない経路と型検査は合格 | 未着手 |
| 15 | コメント/Markdown表示で選択が消えない・file:画像の拡大とコピー | 本体画面（実装経路は本人判断） | 実操作合格（本家） | 会話の文字をマウスで選択→他タブのラベル更新5回・返答の流入中4秒でも選択が残る（旧版で直した消失は本家で再現せず、本体変更なし）。file:画像は会話内に表示（320px）、押すと拡大表示、右クリックに「画像をコピー」（押下で実クリップボードへ写ることを確認＝副作用として1回上書き）。コメント欄のMarkdownは未確認 | 未着手 |
| 16 | 構造化チャットのClaudeが途中経過と返事を日本語で書き、ブラウザ作業は本人のChromeを既定にする | host extension（構造化起動の system prompt 追記） | 実操作合格（指示の到達、stub） | 通常の構造化会話とBot会話の起動時、ClaudeのinitializeのappendSystemPromptに「日本語で簡潔に」「本人のChrome（Claude in Chrome）を既定、購入・送信・本番・ログインは内蔵ブラウザでhandoff」が入り、Botでは自身のSOUL等の後ろに付く。実LLMの応答言語は未確認 | 未着手 |
| 17 | 旧Claudex（relay-desktop）に保存した案件・AI社員・会話を、読むだけで見る | 本体改変（実装経路は本人判断） | 実操作合格（本人データの写し、プラグイン 616793f575a） | 新プラグイン orchimera-claudex-archive の右サイドバー「旧Claudex」パネルに、本人の relay-desktop の写し（隔離HOME）から案件3・AI社員3・会話53件が出て、会話を開くと本文（5件）を読める。読み取りは旧版と同じ上限・伏せ字・シンボリックリンク拒否。本人の元データは読むだけ（写しを使用） | 未着手 |
| 18 | AI金庫（会話履歴）にClaude・Codexの本人の会話だけが漏れずに出る | 本家AI Vault（仮説） | 実操作合格（偽履歴） | 隔離HOMEの偽履歴でaiVault.listSessions: Claude本人・/goal始まり（題名「/goal …」）・Codex本人・Codexデスクトップ自動化が出て、Claude/Codexのサブエージェントは出ない。旧版との差（vscode+thread_source=subagent、発話なし空スレッド）は本人の実Codex履歴191件中0件のため本体変更なし | 実機未確認 |
| 19 | デスクトップで古いワークスペースを片付ける（フォルダが消えた作業場所を失うもの無しとして選べる・片付けの別ウィンドウを前に出す） | 本体改変（実装経路は本人判断） | 実操作合格（本体拡張） | フォルダが消えた作業場所を失うもの無しとして選べる（daf52d4ede3）。片付け画面のヘッダ「別ウィンドウで開く」で別窓に一覧が移り、元画面のモーダルは閉じ、窓内の閉じるで窓が閉じる（b7792d67fea、隔離アプリで確認） | 未着手 |
| 20 | リモートの無いリポジトリを開いたままでも、git の問い合わせが繰り返されない（リモートを足したらすぐ使う） | 本家部品（仮説） | 実操作合格（本家） | リモートの無いrepo2を開いた候補で、`git remote get-url` の起動を60秒数えて0回。本家は「リモート無し」をリポジトリ設定の署名付きで5分記憶し、リモート追加（設定変更）で読み直す（src/main/git/remotes/remote-url-read-cache.ts）。旧版の修正と同等のため本体変更なし | 未着手 |

## ブラウザ・コンピューター操作

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 21 | 内蔵ブラウザを開く・読む・操作する | `orchimera-browser` | 実操作合格（内蔵ブラウザ） | 候補の orca-browser MCP を stdio で起動し、feat-a の内蔵ブラウザで open→snapshot（ref付き）→タブがワークスペースに出る | 部品済み |
| 22 | 本人のChromeを開く・読む・操作する | `orchimera-browser` | 実操作合格（隔離Chrome） | 隔離プロファイルの試験用Chrome（Chrome for Testing 156、headless、--user-data-dir と専用NativeMessagingHosts、本人のChrome・登録は無変更をhashで確認）に候補の拡張を読み込み、拡張→ネイティブホスト→候補のorchimera-browserが接続。AIのMCPで「user's Chrome」で開く→読み取り（試験ストア）→クリック。本人の実Chromeでは未確認（登録変更が禁止のため） | 部品済み |
| 23 | 取り消せない操作を本人確認で止める | `orchimera-browser` | 実操作合格（内蔵ブラウザ） | 試験ストアの「注文を確定する」click が承認無しで拒否され、サーバーに POST /order が届かない（hitsで確認） | 部品済み |
| 24 | handoffで本人へ渡し、AIへ戻す | `orchimera-browser` | 実操作合格（内蔵＋隔離Chrome） | 隔離プロファイルの試験用Chrome（Chrome for Testing 156、headless、--user-data-dir と専用NativeMessagingHosts、本人のChrome・登録は無変更をhashで確認）に候補の拡張を読み込み、拡張→ネイティブホスト→候補のorchimera-browserが接続。AIのMCPでhandoff中に本人役が操作→resumedで戻り、AIが次のsnapshotで取り戻す。スマホ・通知表示は#63 | 実機未確認 |
| 25 | チャット横にChrome/ブラウザを統合表示 | 未定（プラグインAPI外） | 実操作合格（隔離Chrome） | orchimera-browserの右サイドバー「Chrome」パネル（f252b1ee71a）: 前面の会話の作業場所で開いたChromeタブだけを並べ、画面を約1.5秒ごとに映し、画像のクリックをタブへ中継（試験ストアの「ログイン」を押して /login-done へ遷移）。別の作業場所を前面にすると一覧は空、そのタブの画面要求は拒否。内蔵ブラウザ・PDF・動画は本家の分割ペイン | 未着手 |
| 26 | Macアプリ画面をスマホへ中継 | 補助アプリ/本家修正 | 契約確認（Mac画面許可・実機未確認） | Macアプリ中継を orchimera-browser に移植（mac-relay.mjs）。画面と入力は本家の orca computer（背景入力、前面化しない）。本人がMacでコマンド「Mac アプリ中継: スマホからの操作を許可」を実行するまでスマホには何も返さない。スマホと同じ経路（scope=mobileのペアリングコード・WebSocket）で隔離アプリへ（orca computer は試験用の代役に差し替え）: 許可前は拒否、許可後に画面1枚（800x600）取得、タップが窓座標 (100,150) のクリック、文字入力が type-text になる。本物のMacアプリ・画面収録許可では未確認 | 未着手 |
| 27 | Macロック中の中継 | 補助アプリ/本家修正 | 契約確認（Macロック・実機未確認） | ロック中（ioreg の CGSSessionScreenIsLocked）は絵ではなく要素一覧を返し、要素の押下・値の設定だけ中継（focused test で確認）。実際のロック中操作は未確認 | 未着手 |
| 28 | AIがMacアプリを本人へ渡し（ログイン・コード・権限・最終確認）、本人が止めて戻す。Macの前の本人の操作とぶつからない | 本体改変＋補助アプリ（実装経路は本人判断） | 契約確認（実機未確認） | MCP道具 computer_handoff を orchimera-browser に追加: アプリを本人に渡し、通知・お願い一覧に出し、本人がスマホで「戻す」と resumed で返る（スマホと同じ経路（scope=mobileのペアリングコード・WebSocket）で隔離アプリへ確認）。渡している間・本人がMacを操作中（入力から3秒以内）は、AIの orca computer を agent.tool.before で拒否（focused test）。Macを起こしておく caffeinate は渡している間だけ。本物のアプリでは未確認 | 未着手 |
| 29 | WSLの自宅serveからWindowsのデスクトップをコンピューターユースで操作する | 本体改変（実装経路は本人判断） | 契約確認（自宅Windows未確認） | 本家の computer-use-windows 部品と orca serve（このMacでヘッドレス起動を確認、#34）がある。WSLの自宅serveからWindowsデスクトップの実操作は自宅実機が必要で未確認 | 未着手 |
| 30 | 内蔵ブラウザで取り消せない操作・本番サイトを止め、AI停止中は本人の入力だけ通す | `orchimera-browser` のMCP内蔵経路（`mcp/built-… | 実操作合格（内蔵＋隔離Chrome） | 内蔵ブラウザ（前回）と隔離Chromeの両方で「注文を確定する」がbrowser_confirmation_requiredで止まり、handoffを促す文が返る。AI停止中の本人入力だけ通す動きは未確認 | 実装中（部分実装） |
| 31 | Chromeのプロファイル名・エージェントのカーソル・開いているタブを貸す・会話とタブの対応を再起動後も保つ | `orchimera-browser`＋設定「Chrome接続」 | 一部実操作（隔離Chrome＋設定UI） | タブと会話の対応・再起動復元は既存確認どおり。設定のブラウザ画面に「Chrome接続」を移植し、隔離候補で「Chrome未接続」、接続プロファイル名、タブを貸す操作の入口を非表示CDPで確認。本物のChrome登録を変更しない制約のため実プロファイル名・カーソル・実タブ貸出は未確認 | 実装中（CHR-12のみ部品済み） |

## dot・Bots・仕事

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 32 | dotと会話し記憶を使う | 本家Bot＋移行スクリプト | 実操作合格（fixture） | 純正「新規ボット」でdot作成→Home Chatで会話、純正Home/Items/オートメーション表示 | 部品済み |
| 33 | Chathub・LINE・メールを候補化し、原文で未返信判定 | `orchimera-sources`＋`orchimera-taskgod`（… | 実操作合格（偽の原文） | sources MCP: メール3通（相手→本人返信→相手の追加依頼）を「未返信」、返信で終わるスレッドを「返信済み」と判定し、原文の完全一致引用で先回り材料が作られる。チャット側は#37でdotの会話から通した。Chathub本体からの取得は既存chathub MCPの役割（外部接続のため未確認） | 部品済み |
| 34 | 自宅 serve で dot Bot の Automation が dispatch される | 本家Bots Automations（`--environment <自宅>` … | 契約確認（このMacで代替、自宅実機未確認） | 候補CLIの `orca serve`（ヘッドレス、隔離HOME・隔離userData、127.0.0.1）を起動し、dot Botの「dot 案件・担当追跡」を手動実行→completed（run 13）。自宅WindowsのWSLでは未確認 | 実機未確認 |
| 35 | 自宅 serve で plugin の worker が常駐し続ける | 本家 plugin host（自宅 serve）＋`orchimera-task… | 契約確認（このMacで代替、自宅実機未確認） | 同じヘッドレスserveで7プラグイン（taskgod・browser・workflow・agent-care が running）が常駐。自宅WSLでの長時間常駐は未確認 | 実機未確認 |
| 36 | Mac が止まっている間の通知が本人に届く | 本家通知（自宅 serve）＋ペアリング済みスマホ | 契約確認（自宅実機未確認） | ヘッドレス serve に通知の購読・プッシュ登録（notifications.*、スマホ経路の paired-desktop）がある。Macが止まっている間に自宅serveから実スマホへ届くかは未確認 | 未着手 |
| 37 | 先回り材料を案件状態へ変換 | `orchimera-dot-planning` | 実操作合格（stub） | dotのHome Chatから、取引先の原文「見積書を金曜までに送っていただけますか？」をsources_analyze_chat→sources_build_proactive_material（eligible）→dot_plan_case_transition（needs_user→add_then_set・通知あり）→orca bot item add/set で純正Item #2「取引先A様へ見積書を送る」が「対応が必要」に | 部品済み |
| 38 | 定期チェック・案件追跡を自動実行 | 本家Bots Automations＋setup | 実操作合格（作成・ツール登録・手動実行、stub） | setup-dot-bot.mjs --apply で純正Automationsに「dot 先回りチェック」「dot 案件・担当追跡」を作成し、純正Botツールに orchimera-dot-planning を登録（bots/dot/.orca/bot-tools.json）。そのMCPを起動して dot_plan_case_transition・dot_reconcile_tracked_item を確認。定時実行の結果は未確認。`automations run` で「dot 案件・担当追跡」の run 2 が completed、追跡指示がdotのBot会話としてClaudeに届いた（stub）。実LLMでの Items 更新は未確認 | 部品済み |
| 39 | 担当workerを完了条件まで追跡 | 本家Items＋planning | 実操作合格（stub） | dotからorchestration worker-start --item 2 で担当workerを起動し項目に結び付け（linkedItem #2）。dot_reconcile_tracked_item: 稼働中→継続、不明→終了扱いせず継続、完了だが条件未確認→follow_up、条件確認済み→done | 部品済み |
| 40 | 旧dot Items/案件履歴を移す | `scripts/migrate-dot-history.mjs`＋認可されたB… | 合格（移す対象0件を確認） | 本人のMac全体（find・Spotlight）に旧dotの dot-items.json・dot-cases.json が0件。本番dotは会話をCodex側に持ち旧Items/案件ファイルを作っていない。移行道具は欠落を0件と誤魔化さず止まる設計で、テスト10件合格 | 実装中 |
| 41 | dotの音声通話 | 純正dot Home Chat＋既存voice-bridge＋本体IPC | 部品導入済み（UI・通信契約確認） | ⌥Spaceパネルに「dotと音声通話」ボタンと接続・終了状態を移植。音声接続情報の検証、開始・終了、二重開始拒否を含むfocused test 10件と型検査が合格。本人のマイク・実voice-bridgeを使う通話は未実施 | 部品済み |
| 42 | `⌥Space`からdotへ質問 | 純正dot Home Chat＋macOSグローバルショートカット＋本体クイック質問窓 | 一部実操作（stub、キー操作のみ未確認） | ⌥Space用の非フォーカス奪取パネル、送信・履歴・Esc閉じる・音声ボタンを本体へ移植。runtime socketから純正dot Home Chatへ送信しreceiptと返答を読む通信路、およびfocused test 10件が合格。隔離起動はグローバルショートカットを意図的に無効化するため、実キー押下だけ未確認 | 部品済み |
| 43 | AI社員をBotとして使う | 本家Bots＋本体サイドバー「AI社員」 | 実操作合格（stub、作成入口） | 本人の実AI社員「秘書」の写しを純正Botへ移しHome Chatで送受信済み。サイドバーに「AI社員」を常設し、純正BotsのAI社員だけを列挙するパネルと「純正Botとして作成」入口を追加。隔離候補で空状態、AI社員の説明、名前・役割・使命・作業プロジェクトを持つ作成ダイアログを非表示CDPで確認。新規作成の確定は未実施 | 部品済み |
| 44 | 旧dot会話履歴（`dot-messages.jsonl`）を失わない | `scripts/dot-history-bundle.mjs`・`script… | 合格（失う対象0件を確認） | dot-messages.jsonl は本人のMac全体で0件。dotの記憶（人物15・案件17・日次11）は12/2から ~/.orca/bots/dot/memory にBot形式で存在。原本バイト保存の道具はテスト合格 | 部品済み |
| 45 | 期限リマインド・朝夕ダイジェスト・TaskGod期限の案件化を常駐で知らせる | `orchimera-taskgod` のworker（`worker/dead… | 実操作合格（偽TaskGod） | 偽TaskGodの期限付きタスク3件で、鳴動オン後に通知「【あと2時間の期限】見積書を先方へ送る・契約書に押印して返送／【明日までの期限】請求書の確認」。鳴動オン以前に越えた段は鳴らさない。朝夕ダイジェストは時刻条件のため未観測 | 実装中（TaskGod期限のみ部品済み） |
| 46 | dotの返事の生成UI（選択肢・一覧・承認）にPC・スマホで1回だけ答える | 本体画面・Hub（実装経路は本人判断） | 実操作合格（PC、stub） | dotの質問（選択肢2つ・推奨に星）が純正Itemと通知「dot から質問があります」に出て、「標準プラン 30万円」を選ぶと項目が進行中になり、質問は「Answered 標準プラン 30万円」へ変わって再回答できない。dotに回答が届く。スマホ側は#62以降 | 未着手 |
| 47 | PCのdot画面（会話ルーム・送信・作業/案件/予定済みタブ・カスタマイズ・エージェント切替・MCP管理） | 本家Bots | 一部実操作 | 純正Bots画面（会話・Items・オートメーション）を操作。案件/予定タブ相当は純正Items/Automationsで代替するかは未確認 | 実機未確認 |
| 48 | このPCをdotのホストへ貸し出す | 本家Bots（仮説） | 契約確認（実機未確認） | 純正Botsの「コンピューターをつなぐ」（bots.link.computer、公式スマホ・デスクトップ両方）が候補にある。別PCを実際に貸す操作は未確認 | 実機未確認 |

## TaskGod・オーケストレーション・復旧

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 49 | TaskGod「AI実行」を受ける | `orchimera-taskgod` | 実操作合格（偽TaskGod） | 受け口がinboxの依頼を claim→隔離repoに端末Claudeを起動（依頼文を引数で渡す）→started報告→台帳bindTo。本物のTaskGodには接続しない | 部品済み |
| 50 | 共通台帳を読む・置く・状態更新 | `taskgod-ledger` MCP＋設定「TaskGod」 | 実操作合格（記録型スタブ台帳、設定UI、隔離import） | taskgod-ledger MCPのwhere/search/place/stateは既存確認どおり。設定の「タスクと連携」に「TaskGod 共通台帳」ソースを追加。隔離リハーサルでは旧 `dot-taskgod.json` とcloneのSHA-256一致を確認後、tokenを隔離userDataへ複製しAPIをlocalhostへ差し替え、workerがその接続をimportした。実TaskGodへの通信・書込・接続変更は未実施 | 部品済み |
| 51 | 台帳パネル・セッション表示 | `orchimera-taskgod` 右サイドバー「仕事の台帳」 | 一部実操作（stub台帳＋隔離接続） | 既存の作業場所contextに加え、全体overviewを検索・進行中/完了・プロジェクトで絞る一覧と詳細を移植。詳細から状態変更、確認待ち回答、判断取消、Claude/Codexへ相談、TaskGodで開く、URLコピーを実行するworker契約のfocused testが合格。従来の「未設定」表示はworkerへ旧profile pathが届かない偽陽性だったため証拠から除外。修正後は隔離cloneをimportし、localhostへGETのみ2件を確認。実データを使うパネル表示・実TaskGod操作は未確認 | 部品済み |
| 52 | チーム/ソロオーケストレーション | 本家＋フック | 実操作合格（本家＋切替） | #9の切替で統括指示が届く。worker-start（--item・子ワークツリー・Run）で子workerが起動し親へ状態が返る（本家）。複数子の並行は本物のClaudeで未確認 | 実機未確認 |
| 53 | API一時エラー後に自動再開 | `orchimera-agent-care` | 部品導入済み（未確認） | agent-careの再開は端末型エージェントの会話記録の失敗行を読み「続けて」を送る仕組み。端末型stubが会話記録を書かないため実操作は未確認 | 部品済み |
| 54 | Claude評価アンケートで短文が消えない | `orchimera-agent-care` | 実操作合格 | 端末Claudeの環境に CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1（agent-care） | 部品済み |
| 55 | アプリ停止・フリーズ時に復旧 | 外部keepalive更新 | 判定を候補で確認（dry-run） | keepaliveの写しを候補の隔離userDataへ向けdry-run: 生存pidを検出。候補は / に404を返すため旧判定では「無応答」になり誤再起動する欠陥を発見し、HTTPステータスが返れば応答ありに直す差し替えを cutover/update-keepalive.py に追加（往復確認済み）。凍結400秒→restart、停止→open、本人終了→何もしない。本番keepaliveは未変更 | 部品済み |
| 56 | 会話を別のワークスペースへ移す | 本体（実装経路は本人判断） | 実操作合格（Claude・Codex、本体拡張） | チャットタブの右クリック「別のワークスペースへ移す」→同じホストのワークスペース一覧から選ぶと、会話の記録を移動先へ新しいIDで写し（作業フォルダも移動先に書き換え）、移動先で同じ会話として開き、元のタブは閉じる。移動後の送信は移動先フォルダで続き、二度目の移動も可。記録の無い会話は「まだ保存された会話がありません」で何もしない。Codexの会話・端末型タブの移動は未対応 Codex（d60793fce00）: 隔離HOMEのCodex記録を移動IPCで新しいIDに写し、session_meta・turn_contextの作業フォルダを移動先へ書き換え、AI金庫に移動先の作業フォルダの会話として載ることを確認（Codex本体での再開は未確認、外部認証のため） | 未着手 |
| 57 | ホストのエージェントCLIに別端末からサインイン・反映用の終了・起動補正 | 本体（実装経路は本人判断） | 契約確認（認証禁止のため実行せず） | 別端末からホストのClaude/Codexにサインイン: 本家 accounts.hostSignInStart/Wait/SubmitCode/Cancel（公式スマホのアカウント画面）が候補にある。開始すると本物の認証に触れるため実行していない。反映用の終了・起動補正は #55 の keepalive 差し替え | 未着手 |
| 58 | サーバー再起動後の端末タブ名・エージェント表示・会話の身元 | 本家部品（仮説） | 実操作合格（再起動の記録を再利用） | 隔離アプリを今回6回以上再起動した間、構造化チャットのタブ名（移動元の会話）・エージェント種別（claude）・会話ID（933ff6aa…）が保たれ、移動後も同じ会話として続いた。端末タブ名の保持も確認 | 実機未確認 |
| 59 | 自動化のWebhookと手動実行 | 本家部品（仮説） | 一部実操作（手動実行） | 純正Automationsの手動実行は#38で確認。Webhookは本家ではOrca Cloud接続経由で、外部アカウント認証が要るため未確認 | 実機未確認 |
| 60 | エージェントのフックで動く表示と処理（作業中・完了・承認待ち、前面のエージェント、最初の作業でのブランチ名の自動変更）が、入れ子のエージェントや別の作業場所のアプリで狂わず、承認待… | 本家部品（仮説） | 一部実操作（stub TUI） | 端末Claude代役が本物と同じフック（SessionStart・UserPromptSubmit・Stop・SessionEnd）を実行し、タブが作業中→完了の印に変わり、チャット表示が会話を見つけて追従。入れ子・別作業場所のアプリ・ブランチ名の自動変更は未確認 | 実機未確認 |
| 61 | 端末のペインを開き直すとき、PTY が無いと報告されたペインで「持ち主が変わった」と止まらない | 本家部品（仮説） | 実操作合格（隔離） | 隔離アプリで端末の子プロセス（シェル）をpid指定で終了させPTYの無いペインを作り、画面を再読込して作業場所を開き直しても terminal_pane_owner_changed は0件（app.log）で、ペインは止まらず表示 | 未着手 |

## スマホ・通知

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 62 | スマホで会話・引用・添付・改名・モデル選択 | 本家公式アプリ | 契約確認（実機未確認） | 共通契約: 本家公式スマホアプリが呼ぶRPC 374個はすべて候補に登録（不足0）。scope=mobileのペアリングコードでWebSocket接続し、worktree一覧・bot一覧を取得。会話送信（agentSession.send）・添付・改名・モデル一覧は公式アプリの機能で、候補側RPCあり | 未着手 |
| 63 | スマホで承認・handoff・通知 | 本家＋プラグイン | 契約確認（スマホ実機未確認） | スマホと同じ経路（scope=mobileのペアリングコード・WebSocket）で隔離アプリへmobile.attention.list（新設 orchimera.request 経由）を呼び、AIが渡したMacアプリが「computer-handoff」のお願いとして並ぶ。Hubのホーム帯にお願い一覧を移植（9580b921c89）。承認・通知は公式アプリ | 未着手 |
| 64 | スマホ単体Claude/Codex | 独立部品 | 移植済み（実機未確認） | 旧Hubのスマホ本体ターミナル（device-agent 一式・Termux連携のネイティブ部品 orca-device-agent・with-device-agent.js）をHub版にだけ載せた（ORCA_MOBILE_VARIANT=hub）。型検査・Expo設定の評価は通過。Androidビルドは自宅Windows（Macは禁止）、実機未確認。同梱の local_agent テスト22件中1件は旧版でも同じく失敗 | 未着手 |
| 65 | AIによるスマホ操作 | 独立部品 | 移植済み（実機未確認） | 旧Hubの AIによるスマホ操作（phone_mcp.py・アクセシビリティ部品 orca-phone-control・PhoneControlCard）をHub版にだけ載せた。phone_mcp のテストは通過。実機未確認 | 未着手 |
| 66 | スマホのdot入口（接続先・dot専用の委任許可・渡されたページだけを開く画面） | Hub改変または本家Botsアプリ（実装経路は本人判断） | 実装・契約確認（実機未確認） | Hubのホーム帯の「dot」は、接続中のコンピューターで「dot」という純正Botを探し、公式アプリのBotリンク（publishBotLink）でそのHomeを開く（旧Hubの専用dot画面・pairing.dotHome委任は作らず純正Botsに一本化）。型検査通過、実機未確認 | 未着手 |
| 67 | スマホのdot会話・作業/案件/予定済み/設定タブ・添付 | 本家Botsアプリ（仮説）＋Hub | 契約確認（実機未確認） | 共通契約: 本家公式スマホアプリが呼ぶRPC 374個はすべて候補に登録（不足0）。scope=mobileのペアリングコードでWebSocket接続し、worktree一覧・bot一覧を取得。dot会話・添付は公式アプリのBots会話。作業/案件/予定は純正Items・Automations（公式アプリにあり） | 実機未確認 |
| 68 | スマホのブラウザ操作（引き継ぎバナー・本人入力・タッチパッド・Chromeタブ一覧と知らせ） | Hub改変（実装経路は本人判断）＋`orchimera-browser` | 一部移植（実機未確認） | Macアプリ中継の画面は移植。Chromeタブの引き継ぎバナー部品（MobileBrowserHandoffBanner）を移植。Chromeタブ一覧・知らせ・タッチパッド（browser.automationControl）は公式アプリの内蔵ブラウザで代替、旧Hub専用操作は未移植 | 未着手 |
| 69 | Hubの接続維持・資格情報の保持・キーボード・スワイプ/マイク・日本語表記・Hubビルド表示 | Hub改変（実装経路は本人判断） | 一部（公式アプリ＋Hub） | 接続維持・資格情報は公式アプリ。Hubビルド表示: スマホが接続ごとに mobile.hub.reportBuild で使用中ビルドを報告し、Mac の orchimera-hub パネル「Hub」に公開中ビルドと並べて出る（スマホと同じ経路（scope=mobileのペアリングコード・WebSocket）で隔離アプリへ呼び、versionCode 4321 が記録されることを確認）。キーボード・マイク周りの旧Hub個別改修は未移植 | 未着手 |
| 70 | Hubの別ビルド（本家公式アプリと並べて入れる）と、Macで公開したHubへのアプリ内更新 | Hub改変（実装経路は本人判断） | 実装済み（Androidビルド・実機未確認） | Hub別ビルド: app.config.js に ORCA_MOBILE_VARIANT=hub のときだけ名前「Orchimera」・jp.walkers.orcahub・minSdk34・Hub用プラグインを足す形で移植（本家ビルドは不変、両方の expo config 評価で確認）。アプリ内更新: HubUpdateBanner（orca-hub-updater）と公開スクリプト（orchimera-hub/scripts/hub-publish-android.sh、自宅Windowsでビルド）を移植。APK作成と更新の実機確認は未確認（Macでのビルド禁止） | 未着手 |
| 71 | Hubのホームから dot・音声・判断・チャット（Chathub）を開く | Hub改変（実装経路は本人判断） | 移植済み（実機未確認） | Hubのホーム帯（dot・Bots・音声・判断・チャット）と「仕事の台帳・片付け・スマホ本体」の入口、Chathubを開く hub-chat 画面を、公式ホームのタブの上に Hub版だけ表示（isOrchimeraHubBuild）。音声・判断は埋め込みライブラリ（自宅ビルド）が必要。型検査・web版の束（19経路、本家と同数）検査は通過 | 未着手 |
| 72 | スマホで新しいワークスペースを作るときに、最初の指示と添付をエージェントへ渡す | Hub改変（実装経路は本人判断） | 契約確認（実機未確認） | 共通契約: 本家公式スマホアプリが呼ぶRPC 374個はすべて候補に登録（不足0）。scope=mobileのペアリングコードでWebSocket接続し、worktree一覧・bot一覧を取得。スマホと同じペアリング経路で worktree create --agent claude --prompt を実行し、作成と端末Claudeの起動引数に最初の指示が入ることを確認。添付は未確認 | 未着手 |
| 73 | スマホのワークスペース一覧をPCのボードと同じ状態区分で見て、古いワークスペースを片付ける | 本家部品（仮説）＋Hub改変（片付けは実装経路は本人判断） | 移植済み（実機未確認） | スマホの片付け画面（旧Hub workspace-cleanup）をHub版の /orchimera/[hostId]/cleanup に移植（本家の worktree 読み取りと削除RPCを使用）。型検査通過。一覧と状態区分は公式アプリ | 未着手 |
| 74 | スマホで仕事の台帳（TaskGod）を見て、確認待ちに答える（タスクの画面の置き換え） | Hub改変（実装経路は本人判断）＋`orchimera-taskgod`（台帳の… | 契約確認（スマホ実機未確認） | TaskGod台帳: orchimera-taskgod に mobile.ledger.overview/context/personViewer/personAction を追加し、ホストの orchimera.request（スマホ経路のみ、mobile.* だけ許可）から呼ぶ。スマホと同じ経路（scope=mobileのペアリングコード・WebSocket）で隔離アプリへ偽TaskGodに対し overview 取得、確認待ちに「はい」と回答 → TaskGodに X-Ledger-As: person で届く。mobile.* 以外の名前・未許可プラグインは拒否。スマホ画面（MobileTaskGodScreen・MobileLedgerScreen）を Hub版に移植、型検査通過 | 未着手 |

## 切り替え・差し戻し

| # | 入口・目的 | 移行先 | この候補の状態 | 証拠 | 旧表の状態 |
|---|---|---|---|---|---|
| 75 | 現行データを失わず公式版へ切り替える | `cutover/` | 隔離リハーサル合格・本番は差し戻し済み | 完成した候補bundleを同一volumeへcloneし、`renameatx_np(RENAME_SWAP)` で原子的に交換するよう修正。異なる署名で復号不能な `account-session.json.enc` はclone側だけ隔離して同期復号を避ける。候補1.4.287（app.asar SHA-256 `74b915f9…5321`）を別bundle ID・別HOME/userDataで起動し、同一PIDを30秒維持、main-thread-hangなし、8プラグイン・3 Bots・dot自動化2件・隔離Chrome hostを読み戻した。本番再切替は未実施 | 実機未確認 |
| 76 | 本人の明示指示だけで旧版へ戻す | `rollback.sh --user-said` | focused test合格・本番差し戻し済み | `legacy-Orchimera.app`、旧形式 `Orchimera.app`、候補が未交換、候補が `/Applications` 済み、旧アプリが既に復元済み＋`official-Orca.app` 残存の5中間状態から復元するtestが合格。`--user-said` 無しは引き続き拒否する | 部品済み |
| 77 | 別開発セッションのswapと競合しない | 切替ロック/運用変更 | 原子的交換を実装・競合実機は未確認 | 直接 `ditto` で `/Applications/Orchimera.app` を作る経路を廃止し、完全bundleをstagingしてから原子的に交換する。切替状態を `prepared` から `complete` まで記録し、rollbackが途中状態を判別する。別セッションとの同時実行は未確認 | 未着手 |
| 78 | 全必須行合格後に一度だけ本番切替 | 最終工程 | 失敗後に旧版へ復元済み・再切替禁止 | 2026-12-09の切替は受入不合格。旧 `jp.walkers.claudex-orca`、payload `ec157057`、keepalive activeへ復元しmarkerを消去済み。今回の作業では本番切替を実行していない | 未着手 |

## 候補パッケージの主要導線（2026-12-07）

`pnpm run build:unpack` で候補（1.4.287、f9b31700cb8 時点のコード）を一時 .app にし、隔離HOME・隔離userData・`ORCA_BACKGROUND_LAUNCH=1` で起動（全ウィンドウ非表示・非フォーカスを確認）。7プラグインを読み込み稼働。純正Botsのdot Home Chatで送信→返答、Items（進行中・予定）とオートメーション一覧の表示、入力欄のソロ/チーム切替、設定「ワークスペースのクリーンアップ」→「ワークスペースを確認」→「別ウィンドウで開く」で別窓に一覧（窓も非表示のまま）。確認後に一時 .app（本体・ネイティブ補助2つ）と試験用Chromeを削除。

### 12/9 本番切替失敗の原因

- 候補を `/Applications/Orchimera.app` へ直接コピー中、Chromeが未完成bundleの実行ファイルを起動した。16:22:29のcrash reportは `Electron Framework` 不在のdyld終了を記録しており、bundle置換が非原子的だった。
- 16:22:51に起動した候補本体は自発終了せず、rollback開始まで約3分生存した。`main-thread-hang.json` はmain threadが45秒間 `Security::SecurityServer::ClientSession::decrypt` で停止し、自己回復しなかったことを記録している。旧署名で暗号化したclone内の `profiles/*/account-session.json.enc` を別署名の候補が同期復号したことが起動不能の原因だった。
- rollbackは `backup/Orchimera.app` だけを旧bundleと見なしたが、失敗時点では旧bundleが既に `/Applications` に復元され、backupには候補 `official-Orca.app` が残っていた。この途中復元状態を正常状態として認識できなかった。

### 12/9 別アプリでの切替リハーサル（`orchimera/cutover/rehearse.sh`）

別名・別bundle ID（`local.orchimera.cutover-test`）・別HOME・別userData（失敗時backupのAPFS複製、ペア情報・中継身元を除去、自動化停止、Claude/Codexはstub、mock keychain）で、この候補を `builds.noindex/cutover-test` に置いて実施した。
- 稼働中エージェント: 候補アプリ自身のdaemonを試験ソケットで起動し、本番と同じセッションID 2件に常駐プロセスを置いた。候補は試験daemonを previous として採用し、元のpidのまま再接続。候補が落ちて再起動した後も同じpidへ再接続した。本番アプリ・本番daemonには接続していない。
- タブ: 端末・チャット形式（agent-session）・ブラウザのタブが残り、端末Claudeのチャット表示タブも会話つきで表示された。
- app PID 54441が起動後処理完了から30秒後も同じPIDで生存し、CDP応答とmain-thread-hang未生成を確認した。
- 8プラグインは全件 `running` または正常なlazy `idle` で、error・再承認待ちは0件。プラグイン外依存 `components/dot-bots-bridge` も隔離先へ配置した。dot・fixture AI社員2体のBot化、dot自動化2件の登録が通った。
- 12/8 本番切替の失敗原因の一部を修正済み: プロセス判定（pipefail）、dot-SOUL.md 欠落、setup-dot-bot の重複ツール、独自表示設定がSQLiteプロファイルに効かない。
- 今回移植した独自入口: TaskGod台帳の全体一覧と操作、カードの台帳・AI社員バッジ、Requestsとお願いの常設入口、設定「Chrome接続」「TaskGod」、⌥Spaceとdot音声、別窓チャットの全会話タブ・再起動復元、AI社員パネルと作成入口。
- TaskGod隔離証拠: worker環境へ `ORCHIMERA_LEGACY_USER_DATA` のパスだけを許可し、秘密変数は許可しないfocused testが合格。実設定→cloneのSHA-256一致、隔離tokenの同一hash、worker importログ、localhostへのGET 2件、実設定/token/`~/.orchimera` のhash・size・mtime不変を自動検証した。外向き通信はsandboxで拒否し、app.logでも名前解決拒否を確認した。
- 未確認境界: rehearsalはmock keychainを使い、別署名でのmacOS Keychain復号自体は試していない。旧アカウントセッションは候補へ引き継がず再ログインが必要。実TaskGodへの通信・実データ操作、本人のChrome登録・実タブ貸出、実マイク/voice-bridge、隔離起動で無効になる⌥Spaceの実キー、実データでのカードバッジ、全会話窓から既存外部セッションへの送信、新規AI社員の作成確定、本番再切替は未実施。
