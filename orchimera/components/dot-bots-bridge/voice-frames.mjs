const MAX_SDP_CHARS = 131_072
const MAX_TEXT_CHARS = 4_000

export function voiceBridgeUrl({ host = process.env.VOICE_BRIDGE_HOST?.trim() || '127.0.0.1', port = process.env.VOICE_BRIDGE_PORT || '47900' } = {}) {
  const numericPort = Number(port)
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65_535) {
    throw new Error('voice-bridgeのポートが不正です。')
  }
  if (!/^[a-z0-9.:[\]-]+$/i.test(host)) throw new Error('voice-bridgeのホストが不正です。')
  return `ws://${host}:${numericPort}`
}

export function helloFrame(token) {
  const value = String(token ?? '').trim()
  if (!value) throw new Error('voice-bridgeのトークンがありません。')
  return { type: 'hello', token: value, supportedTargets: ['dot'], features: ['transcripts'] }
}

export function offerFrame({ requestId, sdp }) {
  const value = String(sdp ?? '')
  if (!requestId || !value.startsWith('v=0') || value.length > MAX_SDP_CHARS) {
    throw new Error('音声接続情報が不正です。')
  }
  return { type: 'live_offer', requestId, sdp: value, target: 'dot' }
}

export function sayFrame(text) {
  const value = String(text ?? '').trim()
  if (!value) return null
  return { type: 'live_say', text: Array.from(value).slice(0, MAX_TEXT_CHARS).join('') }
}

export function approvalFrame(requestId, approved) {
  if (!requestId) throw new Error('承認リクエストIDがありません。')
  return { type: 'approval', requestId, approved: approved === true }
}

export function closeFrame() {
  return { type: 'live_close' }
}

export function decodeVoiceFrame(input) {
  let frame
  try {
    frame = typeof input === 'string' ? JSON.parse(input) : input
  } catch {
    return null
  }
  if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') return null
  if (frame.type === 'live_answer' && typeof frame.sdp === 'string' && frame.sdp.startsWith('v=0')) {
    return { type: 'answer', sdp: frame.sdp }
  }
  if (frame.type === 'live_transcript' && (frame.role === 'user' || frame.role === 'assistant') && typeof frame.text === 'string') {
    return { type: 'transcript', role: frame.role, text: frame.text }
  }
  if (frame.type === 'approval_request' && typeof frame.requestId === 'string' && typeof frame.summary === 'string') {
    return { type: 'approval', requestId: frame.requestId, summary: frame.summary }
  }
  if ((frame.type === 'live_error' || frame.type === 'error') && typeof frame.message === 'string') {
    return { type: 'error', message: frame.message }
  }
  if (frame.type === 'agent_reply' || frame.type === 'agent_progress') {
    const text = typeof frame.reply?.text === 'string' ? frame.reply.text.trim() : ''
    return text ? { type: 'status', text } : null
  }
  if (frame.type === 'closed') return { type: 'closed' }
  return null
}
