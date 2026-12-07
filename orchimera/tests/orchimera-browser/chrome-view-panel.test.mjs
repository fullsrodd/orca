// The「Chrome」panel shows only the tabs of the workspace in front: a tab another conversation drives stays out.
import test from 'node:test'
import assert from 'node:assert/strict'
import { tabsOfActiveWorkspace } from '../../plugins/orchimera-browser/worker/chrome-view-panel.mjs'

test('lists the front workspace tabs, matched by legacy id path, and none of another workspace', async () => {
  const rows = [
    { id: 'identity:wt2:a', path: '/w/a', kind: 'worktree' },
    { id: 'identity:wt2:b', path: '/w/b', kind: 'worktree' }
  ]
  const pages = () => [
    { browserPageId: 'p1', title: '見積', url: 'https://a.example/', worktreeId: 'repo::/w/a' },
    { browserPageId: 'p2', title: '別件', url: 'https://b.example/', worktreeId: 'repo::/w/b' },
    { browserPageId: 'p3', title: '未所属', url: 'https://c.example/', worktreeId: null }
  ]
  const deps = (active) => ({ readContext: async () => (active ? { workspaceId: active } : null), workspaces: async () => rows, pages })
  assert.deepEqual(await tabsOfActiveWorkspace(deps('identity:wt2:a')), [{ pageId: 'p1', title: '見積', url: 'https://a.example/' }])
  assert.deepEqual(await tabsOfActiveWorkspace(deps(null)), [])
})
