// The host names a workspace two ways across Orca versions; a mismatch would bind the ledger to the wrong work.
import assert from 'node:assert/strict'
import test from 'node:test'
import { isSameWorktree } from '../../plugins/orchimera-taskgod/worker/placement.mjs'

const row = { id: 'repo-1::/tmp/repo', instanceId: 'ba531fd5-8141-46e9-928b-ba490b09c183' }
const other = { id: 'repo-1::/tmp/other', instanceId: '11111111-2222-3333-4444-555555555555' }

test('the old repoId::path id and the wt2 identity both name the same row, and nothing else', () => {
  assert.equal(isSameWorktree(row, 'repo-1::/tmp/repo'), true)
  assert.equal(isSameWorktree(row, 'identity:wt2:local:ba531fd5-8141-46e9-928b-ba490b09c183'), true)
  assert.equal(isSameWorktree(row, 'wt2:local:ba531fd5-8141-46e9-928b-ba490b09c183'), true)
  assert.equal(isSameWorktree(row, 'identity:wt2:ssh%3Abox:ba531fd5-8141-46e9-928b-ba490b09c183'), true)
  assert.equal(isSameWorktree(other, 'identity:wt2:local:ba531fd5-8141-46e9-928b-ba490b09c183'), false)
  assert.equal(isSameWorktree({ id: 'x' }, 'identity:wt2:local:ba531fd5-8141-46e9-928b-ba490b09c183'), false)
  assert.equal(isSameWorktree(row, 'identity:wt2:local:%E0%A4%A'), false)
  assert.equal(isSameWorktree(row, undefined), false)
})
