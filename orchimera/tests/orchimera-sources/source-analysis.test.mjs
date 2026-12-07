import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyzeChatThread,
  analyzeMailThread,
  buildProactiveMaterial,
  deduplicateMaterials,
  prepareChatCandidates,
  prepareMailCandidates
} from '../../plugins/orchimera-sources/mcp/source-analysis.mjs'

const NOW = Date.parse('2026-12-02T03:00:00Z')
const HOUR = 60 * 60 * 1000

const room = (id, name, sender, body, hoursAgo, extra = {}) => ({
  id,
  name,
  unreadCount: 1,
  lastMessage: {
    id: `$${id}`,
    sender,
    body,
    timestamp: NOW - hoursAgo * HOUR,
    ...extra
  }
})

test('chat discovery keeps other-person last words and marks missing LINE originals', () => {
  const candidates = prepareChatCandidates(
    [
      room('pm', 'PM定例', '細谷成 (Google Chat)', '確認をお願いします', 1),
      room('mine', '営業', '古谷大輝', '了解です', 2),
      room('bot', 'Slack bridge bot', 'Slack bridge bot', 'state', 1),
      room(
        'line',
        'LINE 池田さん',
        '池田龍一 (LINE)',
        'LINE rich message. Check LINE for full details.\n\nPreview:\n候補日は3日です',
        3
      ),
      room('old', '昔', '山田', '古い', 24 * 8)
    ],
    { owner: '古谷大輝', now: NOW }
  )
  assert.deepEqual(
    candidates.map((candidate) => candidate.key),
    ['pm', 'line']
  )
  assert.equal(candidates[0].needsFullRead, false)
  assert.equal(candidates[1].needsFullRead, true)
})

test('mail discovery remains a candidate and never decides from unread or snippet', () => {
  const candidates = prepareMailCandidates({
    error: 'one account failed',
    threads: [
      {
        id: 'google~abc',
        subject: '確認依頼',
        participants: [{ name: '取引先' }],
        snippet: 'ご確認ください',
        ts: NOW - HOUR,
        unread: false,
        accountEmail: 'owner@example.com',
        relevance: { reason: 'unconfirmed' }
      }
    ]
  })
  assert.deepEqual(candidates, [
    {
      source: 'mail',
      key: 'google~abc',
      account: 'owner@example.com',
      title: '確認依頼',
      sender: '取引先',
      preview: 'ご確認ください',
      at: NOW - HOUR,
      unread: false,
      automated: false,
      needsFullRead: true
    }
  ])
})

test('chat analysis only claims pending inside complete observed history', () => {
  const messages = [
    { id: '$1', sender: '@other:x', timestamp: NOW - 2 * HOUR, body: '確認をお願いします' },
    { id: '$2', sender: '@owner:x', timestamp: NOW - HOUR, body: '確認します' },
    { id: '$3', sender: '@other:x', timestamp: NOW - HOUR / 2, body: '本日中にお願いします' }
  ]
  const analysis = analyzeChatThread(messages, {
    roomId: '!room:x',
    ownerId: '@owner:x',
    complete: true
  })
  assert.equal(analysis.state, 'pending')
  assert.equal(analysis.lastInbound.id, '$3')
  assert.equal(analysis.lastOutbound, null)
  assert.deepEqual(analysis.reasons, ['upstream_sync_unverified'])

  const limited = analyzeChatThread(messages, {
    roomId: '!room:x',
    ownerId: '@owner:x',
    complete: false
  })
  assert.equal(limited.state, 'pending')
  assert.ok(limited.reasons.includes('history_scope_incomplete'))
})

test('LINE placeholder makes the reply state unknown', () => {
  const analysis = analyzeChatThread(
    [
      {
        id: '$line',
        sender: '@line:x',
        timestamp: NOW,
        body: 'LINE rich message. Check LINE for full details.\n\nPreview:\n対応してください'
      }
    ],
    { roomId: '!line:x', ownerId: '@owner:x', complete: true }
  )
  assert.equal(analysis.state, 'unknown')
  assert.ok(analysis.reasons.includes('line_rich_body_missing'))
})

test('mail analysis recognizes a later owner reply', () => {
  const analysis = analyzeMailThread(
    {
      messages: [
        {
          id: 'm1',
          from: 'client@example.com',
          to: 'owner@example.com',
          at: NOW - 2 * HOUR,
          body: '資料をお願いします'
        },
        {
          id: 'm2',
          from: 'Owner <owner@example.com>',
          to: 'client@example.com',
          at: NOW - HOUR,
          body: '添付します'
        }
      ]
    },
    { threadId: 'thread-1', ownerEmail: 'owner@example.com', complete: true }
  )
  assert.equal(analysis.state, 'answered')
  assert.equal(analysis.lastOutbound.id, 'm2')
})

test('proactive material needs a complete pending thread and exact request quote', () => {
  const analysis = analyzeMailThread(
    {
      messages: [
        {
          id: 'm1',
          from: 'client@example.com',
          to: 'owner@example.com',
          at: NOW,
          body: '12月3日までに見積書をお願いします。'
        }
      ]
    },
    { threadId: 'thread-1', ownerEmail: 'owner@example.com', complete: true }
  )
  const material = buildProactiveMaterial(analysis, {
    title: '見積書のお願い',
    owner: 'user',
    classification: 'request',
    quote: '12月3日までに見積書をお願いします。'
  })
  assert.equal(material.eligible, true)
  assert.match(material.scope, /upstream_sync_unverified/)
  assert.ok(!JSON.stringify(material).includes('owner@example.com'))

  const invalid = buildProactiveMaterial(analysis, {
    title: '見積書のお願い',
    owner: 'user',
    classification: 'fyi',
    quote: '12月3日までに見積書をお願いします。'
  })
  assert.equal(invalid.eligible, false)
  assert.ok(invalid.reasons.includes('not_personal_request_or_alert'))

  const wrongOwner = buildProactiveMaterial(analysis, {
    title: '見積書のお願い',
    owner: 'other',
    classification: 'request',
    quote: '12月3日までに見積書をお願いします。'
  })
  assert.equal(wrongOwner.eligible, false)
  assert.ok(wrongOwner.reasons.includes('owner_unverified'))
})

test('deduplication is explicit and does not write Bot memory', () => {
  const materials = [
    { eligible: true, evidenceId: 'a' },
    { eligible: true, evidenceId: 'b' },
    { eligible: false }
  ]
  assert.deepEqual(deduplicateMaterials(materials, ['a']), {
    fresh: [{ eligible: true, evidenceId: 'b' }],
    seen: ['a', 'b']
  })
})
