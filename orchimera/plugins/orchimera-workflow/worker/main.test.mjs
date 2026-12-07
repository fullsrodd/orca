import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import { createWorkflowActivation } from './main.mjs'

const main = {
  default: createWorkflowActivation({
    readStatus: async () => ({
      installed: false,
      connection: 'unknown',
      version: null,
      port: null,
      quota: null
    })
  })
}

const hooks = [
  'workspace.create.before',
  'workspace.create.after',
  'agent.launch.before',
  'agent.prompt.before'
]

let worker

afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('status barを更新し、安全plan commandはrepoを変更しない', async () => {
  const host = mockHost({
    capabilities: ['workspace:read', 'workspace:create', 'agent:launch'],
    results: {
      'workspace.readContext': {
        workspaceId: 'feature-id',
        branch: 'feature/login',
        displayName: 'ログイン修正',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'feature-id',
            kind: 'worktree',
            name: 'ログイン修正',
            projectId: 'project-1',
            path: '/repo/feature',
            branch: 'feature/login',
            hostId: 'local',
            status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: 1 }
          },
          {
            id: 'main-id',
            kind: 'worktree',
            name: 'main',
            projectId: 'project-1',
            path: '/repo/main',
            branch: 'main',
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1 }
          }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          { id: 'project-1', name: 'app', kind: 'git', hostId: 'local', path: '/repo/main' }
        ],
        truncated: false
      }
    }
  })
  worker = await mountWorker(main, {
    host,
    commands: [
      'orchimera-workflow.opencodexStatus',
      'orchimera-workflow.mergeCleanupPlan',
      'orchimera-workflow.createWorkspace'
    ],
    hooks
  })
  assert.equal(host.callsOf('statusBar.update').length, 1)
  const result = await worker.command('orchimera-workflow.mergeCleanupPlan', { base: 'main' })
  assert.match(result, /変更は未実行/)
  assert.deepEqual(host.calls.map((call) => call.method), [
    'statusBar.update',
    'workspace.readContext',
    'workspace.list',
    'project.list',
    'notifications.show'
  ])
})

test('create commandは明示promptを保ったworkspace.createだけを呼ぶ', async () => {
  const host = mockHost({
    capabilities: ['workspace:read', 'workspace:create', 'agent:launch'],
    results: { 'workspace.create': { workspaceId: 'w-created', terminalId: 't-created' } }
  })
  worker = await mountWorker(main, {
    host,
    commands: [
      'orchimera-workflow.opencodexStatus',
      'orchimera-workflow.mergeCleanupPlan',
      'orchimera-workflow.createWorkspace'
    ],
    hooks
  })
  await worker.command('orchimera-workflow.createWorkspace', {
    projectId: 'project-1',
    name: '日本語の作業名',
    agent: 'claude',
    prompt: '本人が書いた指示'
  })
  const createCall = host.callsOf('workspace.create')[0]
  await worker.deactivate()
  worker = undefined
  assert.deepEqual(createCall, {
    projectId: 'project-1',
    name: '日本語の作業名',
    agent: 'claude',
    prompt: '本人が書いた指示',
    open: false
  })
})

test('hook列は空のlaunch promptだけ表示名へ補完する', async () => {
  const host = mockHost({ capabilities: ['workspace:read', 'workspace:create', 'agent:launch'] })
  worker = await mountWorker(main, {
    host,
    commands: [
      'orchimera-workflow.opencodexStatus',
      'orchimera-workflow.mergeCleanupPlan',
      'orchimera-workflow.createWorkspace'
    ],
    hooks
  })
  await worker.hooks.fire('workspace.create.before', {
    kind: 'worktree',
    projectId: 'project-1',
    name: '日本語の作業名'
  })
  await worker.hooks.fire('workspace.create.after', {
    workspaceId: 'w1',
    kind: 'worktree',
    path: '/repo/w1',
    branch: 'generated'
  })
  await worker.hooks.fire('agent.launch.before', {
    agent: 'claude',
    workspaceId: 'w1',
    workspaceKind: 'worktree',
    terminalId: 't1',
    command: 'claude',
    env: {}
  })
  const decision = await worker.hooks.fire('agent.prompt.before', {
    agent: 'claude',
    terminalId: 't1',
    prompt: '',
    inputKind: 'launch'
  })
  assert.equal(decision.event.prompt, '日本語の作業名')
})

test('auto lane moves only on transitions and never out of completed', async () => {
  const { laneFor } = await import('./auto-lane.mjs')
  assert.equal(laneFor(null, 'working', 'todo'), 'in-progress')
  assert.equal(laneFor('working', 'done', 'in-progress'), 'in-review')
  assert.equal(laneFor('working', 'working', 'todo'), null)
  assert.equal(laneFor('working', 'done', 'completed'), null)
  assert.equal(laneFor(null, 'done', 'todo'), null)
})
