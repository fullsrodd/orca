#!/usr/bin/env node
// A stand-in for the chathub MCP: a stdio MCP server whose `chathub_messages` tool returns fixed,
// made-up mail and chat messages. It connects to nothing and reads nothing but its arguments.
// --set a|b chooses one of two fixed sets (default: both).
import { createInterface } from 'node:readline'

const set = process.argv.includes('--set') ? process.argv[process.argv.indexOf('--set') + 1] : 'all'

const SETS = {
  a: [
    { kind: 'mail', thread_id: 'thread-a1', message_id: 'mail-a1-1', subject: '見積の件（架空）', from: '架空商事 <taro@example.invalid>', from_me: false, sent_at: '2026-11-09T01:00:00Z', body: '見積をご確認ください（架空の本文）', account: 'me@example.invalid' },
    { kind: 'mail', thread_id: 'thread-a1', message_id: 'mail-a1-2', subject: '見積の件（架空）', from: 'me@example.invalid', from_me: true, sent_at: '2026-11-09T02:00:00Z', body: '承知しました（架空の返信）', account: 'me@example.invalid' }
  ],
  b: [
    { kind: 'chat', room_id: '!room-b:example.invalid', message_id: 'chat-b1-1', room: '架空チーム', from: '架空花子', from_me: false, sent_at: 1_762_650_000_000, body: '明日の打ち合わせはどうしますか（架空）' },
    { kind: 'chat', room_id: '!digest:example.invalid', message_id: 'chat-digest-1', room: 'team-MENTIONS', from: '架空花子', from_me: false, sent_at: 1_762_650_100_000, body: '（Mention digest の架空の部屋）' }
  ]
}
const messages = set === 'a' ? SETS.a : set === 'b' ? SETS.b : [...SETS.a, ...SETS.b]

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  if (method === 'initialize') {
    write({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'chathub-stub', version: '0.0.0' } } })
  } else if (method === 'tools/list') {
    write({ jsonrpc: '2.0', id, result: { tools: [{ name: 'chathub_messages', description: 'Fixed made-up messages', inputSchema: { type: 'object', properties: {} } }] } })
  } else if (method === 'tools/call' && params?.name === 'chathub_messages') {
    write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ messages }) }] } })
  } else {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown ${method}` } })
  }
})
