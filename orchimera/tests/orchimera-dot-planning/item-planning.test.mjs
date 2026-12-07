import assert from 'node:assert/strict'
import test from 'node:test'
import {
  planCaseTransition,
  reconcileTrackedItem
} from '../../plugins/orchimera-dot-planning/mcp/item-planning.mjs'

const material = {
  eligible: true,
  evidenceId: 'evidence-1',
  title: '見積書のお願い',
  quote: '12月3日までに見積書をお願いします。'
}

test('case planning maps only verified material to official Bot Item states', () => {
  assert.deepEqual(planCaseTransition({ material: { eligible: false }, disposition: 'needs_user' }), {
    notification: 'quiet',
    itemAction: 'none',
    reasons: ['evidence_not_eligible']
  })

  const decision = planCaseTransition({
    material,
    disposition: 'needs_user',
    decision: {
      question: '今日中に見積書を作りますか?',
      options: [{ label: '作る' }, { label: '見送る', detail: '先方へ延期を相談' }],
      recommended: 0
    }
  })
  assert.equal(decision.status, 'needs_you')
  assert.equal(decision.notification, 'notify')
  assert.equal(decision.itemAction, 'add_then_set')
  assert.equal(decision.decision.recommended, 0)

  const waiting = planCaseTransition({
    material,
    disposition: 'external_wait',
    currentStatus: 'working',
    wait: '先方の仕様回答'
  })
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.itemAction, 'set')
  assert.equal(waiting.note, '先方の仕様回答')

  const fyi = planCaseTransition({ material, disposition: 'fyi' })
  assert.equal(fyi.itemAction, 'none')
  assert.equal(fyi.notification, 'quiet')
})

test('tracked work never treats unverifiable as exited or closes without done-means evidence', () => {
  assert.deepEqual(
    reconcileTrackedItem({ status: 'working', workers: [{ state: 'unknown' }] }),
    {
      action: 'none',
      notification: 'quiet',
      status: 'working',
      reasons: ['worker_unverifiable_not_exited']
    }
  )

  const unfinished = reconcileTrackedItem({
    status: 'working',
    workers: [{ state: 'completed' }],
    doneMeansSatisfied: false
  })
  assert.equal(unfinished.action, 'follow_up')
  assert.equal(unfinished.status, 'working')

  const done = reconcileTrackedItem({
    status: 'working',
    workers: [{ state: 'completed' }],
    doneMeansSatisfied: true
  })
  assert.equal(done.action, 'done')
  assert.equal(done.status, 'done')
})

test('owner decisions and external waits take precedence over worker observations', () => {
  const needsUser = reconcileTrackedItem({
    status: 'working',
    workers: [{ state: 'working' }],
    decision: { question: 'A案で進めますか?', options: [{ label: 'A案' }, { label: 'B案' }] }
  })
  assert.equal(needsUser.status, 'needs_you')
  assert.equal(needsUser.notification, 'notify')

  const waiting = reconcileTrackedItem({
    status: 'working',
    workers: [{ state: 'completed' }],
    externalWait: 'CIの完了'
  })
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.note, 'CIの完了')
})
