function sameHost(left, right) {
  return (left ?? 'local') === (right ?? 'local')
}

export function planMergeCleanup(context, workspaces, args = {}, projects = []) {
  if (!context?.workspaceId) {
    return { ready: false, reason: '現在のワークスペースを特定できません。' }
  }
  const workspace = workspaces.find((row) => row.id === context.workspaceId)
  if (!workspace) {
    return { ready: false, reason: '現在のワークスペースを一覧から確認できません。' }
  }
  if (workspace.kind !== 'worktree') {
    return { ready: false, reason: 'フォルダ型ワークスペースはマージ・削除の対象にできません。' }
  }
  if (!workspace.branch) {
    return { ready: false, reason: 'ブランチが不明なため、マージ先を判断できません。' }
  }
  if (workspace.status?.state === 'working' || workspace.status?.state === 'permission') {
    return { ready: false, reason: 'エージェントが作業中または確認待ちです。完了を確認してから計画してください。' }
  }
  const explicitBase = typeof args.base === 'string' && args.base.trim() ? args.base.trim() : null
  const project = projects.find(
    (row) => row.id === workspace.projectId && sameHost(row.hostId, workspace.hostId)
  )
  const canonical = project
    ? workspaces.filter(
        (row) =>
          row.kind === 'worktree' &&
          row.projectId === workspace.projectId &&
          sameHost(row.hostId, workspace.hostId) &&
          row.path === project.path &&
          row.branch
      )
    : []
  const base = explicitBase ?? (canonical.length === 1 ? canonical[0].branch : null)
  if (!base) {
    return {
      ready: false,
      reason:
        'マージ先が未確定です。Orcaに登録された正本checkoutが一意でないため、コマンド引数に {"base":"main"} のように明示してください。表示名からは推測しません。'
    }
  }
  if (base === workspace.branch || base === `refs/heads/${workspace.branch}`) {
    return { ready: false, reason: '現在のブランチ自身をマージ先にはできません。' }
  }
  const baseWorkspace = workspaces.find(
    (row) =>
      row.kind === 'worktree' &&
      row.projectId === workspace.projectId &&
      sameHost(row.hostId, workspace.hostId) &&
      (row.branch === base || `refs/heads/${row.branch}` === base)
  )
  if (!baseWorkspace) {
    return {
      ready: false,
      reason: `${base} のcheckoutを同じ実行ホストで確認できません。リモートや未checkoutのbranchへはこのコマンドから変更を加えません。`
    }
  }

  return {
    ready: true,
    workspace,
    baseWorkspace,
    checks: [
      '対象・マージ先の両方で未コミット／未追跡ファイルがない',
      '対象branchのcommitがremoteへpush済み（remoteがある場合）',
      'mergeまたはrebaseの途中ではない',
      'GitHub PR／GitLab MR等のレビューが確定している、またはレビュー不要と本人が判断した',
      `${workspace.branch} を ${base} へマージして競合がない`
    ],
    cleanup:
      '上の確認とマージ後、Orca本家の「Delete Worktree」で本人が対象を確認して削除します。branch/worktree削除はこのコマンドでは実行しません。'
  }
}

export function formatMergeCleanupPlan(plan) {
  if (!plan.ready) {
    return `マージして片付ける: 実行しません\n${plan.reason}`
  }
  return [
    'マージして片付ける: 安全確認の計画（変更は未実行）',
    `対象: ${plan.workspace.name} (${plan.workspace.branch})`,
    `マージ先: ${plan.baseWorkspace.name} (${plan.baseWorkspace.branch})`,
    '',
    ...plan.checks.map((check, index) => `${index + 1}. ${check}`),
    '',
    plan.cleanup
  ].join('\n')
}
