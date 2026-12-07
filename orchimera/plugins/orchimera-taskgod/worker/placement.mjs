// Where a TaskGod run goes on this computer (no side effects). Same order as Orchimera's
// taskgod-dispatch-placement.ts; see docs/reference/taskgod-orchimera-dispatch.md there.
import { basename, resolve } from 'node:path'

/** Lets another computer that holds the task's workspace claim it first. */
export const DISPATCH_CLAIM_AFTER_MS = 15_000

export const workspaceNativeId = (instanceId) => `workspace:${instanceId}`

const samePath = (a, b) => resolve(a) === resolve(b)
const worktreeByRef = (snapshot, ref) =>
  snapshot.worktrees.find((w) => w.instanceId && workspaceNativeId(w.instanceId) === ref)

export function repoLabel(repo) {
  return repo.displayName?.trim() || basename(repo.path)
}

function inRepo(snapshot, repo) {
  if (repo.kind !== 'folder') {
    return { kind: 'newWorktree', repoId: repo.id }
  }
  const only = snapshot.worktrees.find((w) => w.repoId === repo.id)
  return only
    ? { kind: 'launch', worktreeId: only.id, bind: true }
    : { kind: 'fail', error: `フォルダ「${repoLabel(repo)}」の作業場所が見つかりません` }
}

export function decidePlacement(dispatch, snapshot, now, host) {
  if (dispatch.continues_session || dispatch.workspace_ref) {
    const wt = dispatch.workspace_ref ? worktreeByRef(snapshot, dispatch.workspace_ref) : undefined
    if (!wt) {
      return { kind: 'fail', error: '続きの元の作業場所が、このコンピューターの Orca に見つかりません' }
    }
    return dispatch.continues_provider_session
      ? { kind: 'resume', worktreeId: wt.id, providerSession: dispatch.continues_provider_session }
      : { kind: 'launch', worktreeId: wt.id, bind: false }
  }
  if (dispatch.choice) {
    const { optionId, path } = dispatch.choice
    if (optionId?.startsWith('repo:')) {
      const repo = snapshot.repos.find((r) => r.id === optionId.slice('repo:'.length))
      return repo ? inRepo(snapshot, repo) : { kind: 'fail', error: '選ばれたプロジェクトが見つかりません' }
    }
    if (path) {
      const wt = snapshot.worktrees.find((w) => samePath(w.path, path))
      if (wt) {
        return { kind: 'launch', worktreeId: wt.id, bind: true }
      }
      const repo = snapshot.repos.find((r) => samePath(r.path, path))
      return repo
        ? inRepo(snapshot, repo)
        : { kind: 'fail', error: `「${path}」は Orca のプロジェクトとして登録されていません` }
    }
    return { kind: 'fail', error: '作業場所の答えを読めません' }
  }
  for (const ref of dispatch.task_workspaces ?? []) {
    const wt = worktreeByRef(snapshot, ref)
    if (wt) {
      return { kind: 'launch', worktreeId: wt.id, bind: false }
    }
  }
  // A parent's workspace may have its own agent at work, so a child gets a new worktree.
  for (const ref of dispatch.parent_workspaces ?? []) {
    const wt = worktreeByRef(snapshot, ref)
    const repo = wt && snapshot.repos.find((r) => r.id === wt.repoId)
    if (repo) {
      return inRepo(snapshot, repo)
    }
  }
  if (dispatch.project_path) {
    const repo = snapshot.repos.find((r) => samePath(r.path, dispatch.project_path))
    if (repo) {
      return inRepo(snapshot, repo)
    }
  }
  for (const ref of dispatch.project_workspaces ?? []) {
    const wt = worktreeByRef(snapshot, ref)
    const repo = wt && snapshot.repos.find((r) => r.id === wt.repoId)
    if (repo) {
      return inRepo(snapshot, repo)
    }
  }
  const projectName = dispatch.project_name?.trim().toLowerCase()
  if (projectName) {
    const named = snapshot.repos.filter((r) => repoLabel(r).toLowerCase() === projectName)
    if (named.length === 1) {
      return inRepo(snapshot, named[0])
    }
  }
  if (dispatch.dispatch_host !== host && now - Date.parse(dispatch.created_at) < DISPATCH_CLAIM_AFTER_MS) {
    return { kind: 'wait' }
  }
  return { kind: 'triage' }
}

/** First instruction to an agent started on the shared desk because no workspace matched. */
export function triagePreamble(dispatch) {
  const project = dispatch.project_name?.trim()
  const unmatched = project ? `（TaskGod のプロジェクト「${project}」に対応する場所が見つかりませんでした）` : ''
  return [
    `【作業場所について】このタスクには、このコンピューターの作業場所が結び付いていません${unmatched}。そのため共通の作業机で起動しています。`,
    '本人には聞かずに、あなたが判断してください。',
    '1. タスクの内容と `orca repo list` から、作業すべきプロジェクトを決める。リポジトリのコードを変えるなら、そのリポジトリで `orca worktree create --repo id:<id> --name <名前> --no-parent` で作業場所を作り、そのパスで作業する。コードを触らない仕事なら、この作業机のまま進めてよい。',
    `2. 決めた作業場所をタスクに結ぶ: 台帳の道具（taskgod-ledger の ledger_guide と ledger_place、kind は bindTo、item は ${dispatch.task_id}）で記録する（理由と見た物を残す）。次からはそこで起動されます。`,
    '3. どこにも当てはまらず判断できない場合だけ、その理由を書いて止まる。',
    '',
    '---',
    ''
  ].join('\n')
}

export function dispatchWorktreeName(dispatch) {
  return `taskgod-${dispatch.task_id.slice(0, 8)}-${dispatch.id.slice(0, 6)}`
}

export function followUpPrompt(dispatch) {
  const ask = dispatch.user_instructions?.trim() || '前回の続きから、タスクの完了に向けて進めてください。'
  return `TaskGod からの続きの依頼です（タスク ${dispatch.task_id}）。\n\n${ask}`
}

/**
 * Whether a `worktree list` row is the workspace the host named. Orca before the wt2 identity
 * passed `repoId::path`; Orca 1.4.28x passes `identity:wt2:<host>:<instanceId>` (URI-encoded parts).
 */
export function isSameWorktree(row, workspaceId) {
  if (typeof workspaceId !== 'string' || !row) return false
  if (row.id === workspaceId) return true
  const match = /^(?:identity:)?wt2:[^:]*:([^:]+)$/.exec(workspaceId)
  if (!match || !row.instanceId) return false
  try {
    return decodeURIComponent(match[1]) === row.instanceId
  } catch {
    return false
  }
}
