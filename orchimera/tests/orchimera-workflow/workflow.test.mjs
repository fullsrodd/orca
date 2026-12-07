import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMergeCleanupPlan, planMergeCleanup } from '../../plugins/orchimera-workflow/worker/merge-cleanup-plan.mjs'
import {
  presentOpenCodexStatus,
  readOpenCodexStatus
} from '../../plugins/orchimera-workflow/worker/opencodex-status.mjs'
import { workspaceCreateParams } from '../../plugins/orchimera-workflow/worker/workspace-create-params.mjs'
import { createFirstPromptTracker } from '../../plugins/orchimera-workflow/worker/workspace-first-prompt.mjs'

const workspaces = [
  {
    id: 'feature-id',
    kind: 'worktree',
    name: 'ログイン修正',
    projectId: 'project-1',
    path: '/repo/feature',
    branch: 'feature/login',
    hostId: 'local',
    status: { state: 'done' }
  },
  {
    id: 'main-id',
    kind: 'worktree',
    name: 'main',
    projectId: 'project-1',
    path: '/repo/main',
    branch: 'main',
    hostId: 'local',
    status: { state: 'inactive' }
  }
]

test('OpenCodexの取得不能を利用率0%にしない', async () => {
  const status = await readOpenCodexStatus({
    homeDirectory: '/missing',
    readText: async () => {
      throw new Error('missing')
    },
    fetchImpl: async () => {
      throw new Error('offline')
    }
  })
  assert.deepEqual(status, {
    installed: false,
    connection: 'unknown',
    version: null,
    port: null,
    quota: null
  })
  assert.equal(presentOpenCodexStatus(status).text, 'OpenCodex: 不明')
  assert.match(presentOpenCodexStatus(status).tooltip, /利用率不明/)
})

test('readyzの別サービスをOpenCodexと誤認しない', async () => {
  const status = await readOpenCodexStatus({
    homeDirectory: '/home',
    readText: async (path) => (path.endsWith('runtime-port.json') ? '{"port":10123}' : '{"quotas":{}}'),
    fetchImpl: async () => new Response('{"service":"other"}', { status: 200 })
  })
  assert.equal(status.connection, 'stopped')
  assert.equal(status.port, null)
})

test('新しいquotaだけをstatus bar用に投影する', async () => {
  const now = 2_000_000_000_000
  const status = await readOpenCodexStatus({
    homeDirectory: '/home',
    now,
    readText: async (path) =>
      path.endsWith('runtime-port.json')
        ? '{"port":10100}'
        : JSON.stringify({ quotas: { account: { weeklyPercent: 72.4, updatedAt: now } } }),
    fetchImpl: async () => new Response('{"service":"opencodex","version":"3.2.1"}', { status: 200 })
  })
  assert.equal(status.connection, 'connected')
  assert.equal(status.quota.weeklyPercent, 72.4)
  assert.equal(presentOpenCodexStatus(status).text, 'OpenCodex: 72%')
})

test('マージ先の明示も正本checkoutもなければplanを拒否する', () => {
  const plan = planMergeCleanup(
    { workspaceId: 'feature-id', branch: 'feature/login', displayName: 'ログイン修正', terminals: [] },
    workspaces
  )
  assert.equal(plan.ready, false)
  assert.match(formatMergeCleanupPlan(plan), /変更は未実行|実行しません/)
})

test('Orca登録の正本checkoutが一意なら日常commandから安全planを作れる', () => {
  const plan = planMergeCleanup(
    { workspaceId: 'feature-id', branch: 'feature/login', displayName: 'ログイン修正', terminals: [] },
    workspaces,
    {},
    [{ id: 'project-1', kind: 'git', hostId: 'local', path: '/repo/main' }]
  )
  assert.equal(plan.ready, true)
  assert.equal(plan.baseWorkspace.id, 'main-id')
})

test('Git providerに依存しない安全確認planを返す', () => {
  const plan = planMergeCleanup(
    { workspaceId: 'feature-id', branch: 'feature/login', displayName: 'ログイン修正', terminals: [] },
    workspaces,
    { base: 'main' }
  )
  assert.equal(plan.ready, true)
  assert.match(formatMergeCleanupPlan(plan), /GitHub PR／GitLab MR等/)
  assert.match(formatMergeCleanupPlan(plan), /削除はこのコマンドでは実行しません/)
})

test('作業中・別host・folder workspaceは拒否する', () => {
  const context = { workspaceId: 'feature-id', branch: 'feature/login', displayName: 'ログイン修正', terminals: [] }
  assert.equal(
    planMergeCleanup(context, [{ ...workspaces[0], status: { state: 'working' } }], { base: 'main' }).ready,
    false
  )
  assert.equal(
    planMergeCleanup(context, [workspaces[0], { ...workspaces[1], hostId: 'ssh:home' }], { base: 'main' }).ready,
    false
  )
  assert.equal(
    planMergeCleanup(context, [{ ...workspaces[0], kind: 'folder' }], { base: 'main' }).ready,
    false
  )
})

test('workspace.createは明示promptを保持し、未指定時だけ日本語名を使う', () => {
  assert.deepEqual(
    workspaceCreateParams({ projectId: 'p1', name: 'ログイン修正', agent: 'claude' }).params,
    {
      projectId: 'p1',
      name: 'ログイン修正',
      agent: 'claude',
      prompt: 'ログイン修正',
      open: false
    }
  )
  assert.equal(
    workspaceCreateParams({
      projectId: 'p1',
      name: 'ログイン修正',
      agent: 'claude',
      prompt: '再現テストを先に追加して直す'
    }).params.prompt,
    '再現テストを先に追加して直す'
  )
})

test('hook補完は空のlaunch promptだけを書き換える', () => {
  const tracker = createFirstPromptTracker()
  tracker.beforeCreate({ kind: 'worktree', projectId: 'p1', name: '日本語の作業名' })
  tracker.afterCreate({ kind: 'worktree', workspaceId: 'w1', path: '/repo/w1', branch: 'generated' })
  tracker.beforeLaunch({ workspaceId: 'w1', terminalId: 't1' })
  assert.equal(
    tracker.beforePrompt({ terminalId: 't1', prompt: '', inputKind: 'launch' }),
    '日本語の作業名'
  )
})

test('hook補完は明示promptと並行createを推測で上書きしない', () => {
  const explicit = createFirstPromptTracker()
  explicit.beforeCreate({ kind: 'worktree', projectId: 'p1', name: '作業名' })
  explicit.afterCreate({ kind: 'worktree', workspaceId: 'w1', path: '/repo/w1', branch: 'generated' })
  explicit.beforeLaunch({ workspaceId: 'w1', terminalId: 't1' })
  assert.equal(
    explicit.beforePrompt({ terminalId: 't1', prompt: '本人の指示', inputKind: 'launch' }),
    null
  )

  const overlapping = createFirstPromptTracker()
  overlapping.beforeCreate({ kind: 'worktree', projectId: 'p1', name: '一つ目' })
  overlapping.beforeCreate({ kind: 'worktree', projectId: 'p1', name: '二つ目' })
  overlapping.afterCreate({ kind: 'worktree', workspaceId: 'w1', path: '/repo/w1', branch: 'generated' })
  overlapping.beforeLaunch({ workspaceId: 'w1', terminalId: 't1' })
  assert.equal(overlapping.beforePrompt({ terminalId: 't1', prompt: '', inputKind: 'launch' }), null)
})
