// Solo/team is a message, not a hidden prompt: the next request carries the switch so the user can read it.
export type OrchestrationMode = 'solo' | 'team'
type Entry = { mode: OrchestrationMode; pending: OrchestrationMode | null }

export const TEAM_START_HEADER = '【チームオーケストレーション：統括を任せます】'
export const TEAM_STOP_HEADER = '【ソロオーケストレーションに戻します】'
const REQUEST_MARKER = '\n\n今回の依頼：\n'

const TEAM_START_BODY = [
  'このチャットは、これからチームの統括（coordinator）です。仕事ごとに別のOrca workerを起動し、それぞれ専用のワークツリーで並行して進めさせ、成果を検収・統合します。',
  '始める前に、シェルで `ORCA skills get orchestration` を実行して手順書を読んでください（ORCA は環境変数 ORCA_CLI_COMMAND の値、無ければ orca）。',
  [
    'ルール：',
    '- 人とのやり取り・判断・統合・小さな修正は自分、短い調べものはサブエージェント、長い仕事・並行させたい仕事はworker（orchestration worker-start --worktree new-child）に任せる。並行できる仕事がなければworkerは立てない。',
    '- 同時に動かすworkerは3つまで。同じ成果物の修正は新しいworkerを立てず、同じworkerに送り直す。',
    '- workerが作業中のファイルには手を出さない。数字・固有名詞はbriefに書き写さず、元資料の場所を渡す。',
    '- 報告だけで完了扱いにせず、成果物と検証結果を確かめて検収する。人間への質問はあなたがまとめて行い、報告は日本語で書く。'
  ].join('\n')
].join('\n\n')

const TEAM_STOP_BODY =
  'ここからはソロで進めてください。新しいworkerは起動しないでください。動いているworkerは完了・検収・統合まで管理を続け、分業が必要ならあなた自身のサブエージェントを使ってください。'

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const publish = (): void => listeners.forEach((listener) => listener())

export function subscribeOrchestrationMode(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readOrchestrationMode(scope: string): Entry {
  return entries.get(scope) ?? SOLO
}
const SOLO: Entry = { mode: 'solo', pending: null }

/** Switching back before the next send cancels the unsent instruction. */
export function chooseOrchestrationMode(scope: string, mode: OrchestrationMode): void {
  const entry = readOrchestrationMode(scope)
  if (entry.mode === mode) {
    return
  }
  const pending = entry.pending === null ? mode : null
  entries.set(scope, { mode, pending })
  publish()
}

/** The text to send: a pending switch wraps the user's request, and is then spent. */
export function takeOrchestrationPrompt(scope: string, text: string): string {
  const entry = entries.get(scope)
  if (!entry?.pending) {
    return text
  }
  entries.set(scope, { mode: entry.mode, pending: null })
  publish()
  const head =
    entry.pending === 'team'
      ? `${TEAM_START_HEADER}\n${TEAM_START_BODY}`
      : `${TEAM_STOP_HEADER}\n${TEAM_STOP_BODY}`
  const request = text.trim()
  return request ? `${head}${REQUEST_MARKER}${request}` : head
}
