#!/usr/bin/env node
// A made-up chathub MCP server (stdio, newline-delimited JSON-RPC) for the evidence tests: never the
// real chathub, no network, no real data. It answers evidence:true reads from a fixture file the
// test writes, like tools/mcp-chathub/index.js does (structuredContent, or isError
// "notification_evidence_unavailable"). Every tools/call it receives is appended to the calls file
// (tool name, argument names and evidence flag, and whether the expected env marker arrived — never
// the marker itself). On purpose it writes its argv and env marker to stderr, so the tests can show
// the client never passes stderr on.
// Usage: chathub-evidence-stub.mjs --fixture <file.json> --calls <file.jsonl>
// fixture: { mode?: 'normal'|'hang'|'crash'|'garbage', answers: { "<tool>:<id>": structuredContent |
//            { "$unavailable": true } | { "$textOnly": true } } }
import { appendFileSync, readFileSync } from 'node:fs'

const arg = (name) => {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const fixture = JSON.parse(readFileSync(arg('--fixture'), 'utf8'))
const callsFile = arg('--calls')
process.stderr.write(`stub argv ${process.argv.join(' ')} token ${process.env.CHATHUB_TOKEN ?? ''}\n`)

const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (line.trim()) handle(JSON.parse(line))
  }
})
process.stdin.on('end', () => process.exit(0))

function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'chathub-stub', version: '0' } } })
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: [] } })
  if (method !== 'tools/call') return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown' } })
  const name = params?.name
  const args = params?.arguments ?? {}
  if (callsFile) {
    appendFileSync(callsFile, `${JSON.stringify({ name, argNames: Object.keys(args).sort(), evidence: args.evidence === true, envMarkerArrived: process.env.CHATHUB_TOKEN === process.env.STUB_EXPECT_TOKEN && !!process.env.STUB_EXPECT_TOKEN, paneKey: process.env.ORCA_PANE_KEY ?? null })}\n`)
  }
  if (fixture.mode === 'hang') return
  if (fixture.mode === 'crash') process.exit(3)
  if (fixture.mode === 'garbage') return process.stdout.write('not json\n')
  const id2 = name === 'chathub_messages' ? args.roomId : name === 'chathub_mail_thread' ? args.thread_id : ''
  const answer = fixture.answers?.[`${name}:${id2}`]
  if (args.evidence !== true || !answer || answer.$unavailable) {
    return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'notification_evidence_unavailable; identity or complete original not verified' }] } })
  }
  if (answer.$textOnly) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'plain text only' }] } })
  send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Authenticated read evidence; originals and unverified coverage are in structuredContent.' }], structuredContent: answer } })
}
