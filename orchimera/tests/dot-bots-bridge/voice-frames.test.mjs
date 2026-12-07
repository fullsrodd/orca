import assert from 'node:assert/strict'
import test from 'node:test'
import {
  approvalFrame,
  closeFrame,
  decodeVoiceFrame,
  helloFrame,
  offerFrame,
  sayFrame,
  voiceBridgeUrl
} from '../../components/dot-bots-bridge/voice-frames.mjs'

test('creates the existing voice-bridge dot handshake and offer frames', () => {
  assert.deepEqual(helloFrame('token'), {
    type: 'hello', token: 'token', supportedTargets: ['dot'], features: ['transcripts']
  })
  assert.deepEqual(offerFrame({ requestId: 'r1', sdp: 'v=0\r\noffer' }), {
    type: 'live_offer', requestId: 'r1', sdp: 'v=0\r\noffer', target: 'dot'
  })
  assert.equal(voiceBridgeUrl({ host: '127.0.0.1', port: 47900 }), 'ws://127.0.0.1:47900')
})

test('validates outbound frames and skips empty speech', () => {
  assert.equal(sayFrame('  '), null)
  assert.deepEqual(sayFrame(' 話します '), { type: 'live_say', text: '話します' })
  assert.deepEqual(approvalFrame('a1', true), { type: 'approval', requestId: 'a1', approved: true })
  assert.deepEqual(closeFrame(), { type: 'live_close' })
  assert.throws(() => offerFrame({ requestId: 'r1', sdp: 'bad' }), /不正/)
})

test('decodes answers, transcripts, approvals and errors only', () => {
  assert.deepEqual(decodeVoiceFrame(JSON.stringify({ type: 'live_answer', sdp: 'v=0\r\nanswer' })), {
    type: 'answer', sdp: 'v=0\r\nanswer'
  })
  assert.deepEqual(decodeVoiceFrame({ type: 'live_transcript', role: 'user', text: 'こんにちは' }), {
    type: 'transcript', role: 'user', text: 'こんにちは'
  })
  assert.deepEqual(decodeVoiceFrame({ type: 'approval_request', requestId: 'a1', summary: '公開' }), {
    type: 'approval', requestId: 'a1', summary: '公開'
  })
  assert.deepEqual(decodeVoiceFrame({ type: 'live_error', message: '切断' }), { type: 'error', message: '切断' })
  assert.equal(decodeVoiceFrame('{broken'), null)
  assert.equal(decodeVoiceFrame({ type: 'unknown' }), null)
})
