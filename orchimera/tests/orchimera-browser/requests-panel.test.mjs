// The panel may only open the workspace of a request the worker holds: it names requests by pageId, never by workspace id.
import assert from 'node:assert/strict'
import test from 'node:test'
import { openRequest, readRequests } from '../../plugins/orchimera-browser/worker/requests-panel.mjs'

const rows = [
  { pageId: 'p1', reason: 'ログインしてください', worktreeId: 'repo-1::/r/feat-a', since: 0 },
  { pageId: 'p2', reason: '承認してください', worktreeId: null, since: 0 },
  { pageId: 'p3', reason: '別の窓', worktreeId: 'identity:wt2:local:abc', since: 0 }
]
const listed = [
  { id: 'identity:wt2:local:abc', kind: 'worktree', name: 'feat-b', path: '/r/feat-b' },
  { id: 'identity:wt2:local:def', kind: 'worktree', name: 'feat-a', path: '/r/feat-a' },
  { id: 'folder:x', kind: 'folder', name: 'notes', path: '/r/notes' }
]

test('opens only a held request, and shows requests with or without a known workspace', async () => {
  const opened = []
  const deps = { list: () => rows, workspaces: async () => listed, openWorkspace: async (id) => opened.push(id) }
  assert.deepEqual(await openRequest(deps, { pageId: 'p1' }), { ok: true })
  assert.deepEqual(await openRequest(deps, { pageId: 'p3' }), { ok: true })
  assert.deepEqual(await openRequest(deps, { pageId: 'p2' }), { ok: false, code: 'not_found' })
  assert.deepEqual(await openRequest(deps, { pageId: 'zz', worktreeId: 'identity:wt2:local:abc' }), { ok: false, code: 'not_found' })
  assert.deepEqual(await openRequest(deps, null), { ok: false, code: 'not_found' })
  assert.deepEqual(opened, ['identity:wt2:local:def', 'identity:wt2:local:abc'])

  const vm = await readRequests({ list: () => rows, workspaces: async () => listed, now: () => 5 * 60_000 })
  assert.deepEqual(vm.items.map((i) => [i.pageId, i.workspace, i.canOpen, i.waitingMinutes]), [['p1', 'feat-a', true, 5], ['p2', null, false, 5], ['p3', 'feat-b', true, 5]])
  const failedNames = await readRequests({ list: () => rows, workspaces: async () => { throw new Error('x') }, now: () => 0 })
  assert.equal(failedNames.items[0].canOpen, false)
})
