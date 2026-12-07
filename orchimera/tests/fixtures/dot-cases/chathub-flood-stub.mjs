#!/usr/bin/env node
// A made-up MCP server that answers initialize normally and then floods tools/call, for the
// receive-limit tests (no real chathub, no data). Usage: chathub-flood-stub.mjs <mode> <bytes>
//   exact   — one response line of exactly <bytes> bytes (newline not counted), valid JSON-RPC
//   huge    — one response line of <bytes> bytes, then the newline
//   endless — a response line that never ends: 1 KiB without a newline every millisecond
//   many    — short lines (about 1 KiB each, newline included, for no waiting request) up to <bytes> in all
const [mode, size] = [process.argv[2], Number(process.argv[3])]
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

function handle({ id, method }) {
  if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'flood', version: '0' } } })
  if (method !== 'tools/call') return
  if (mode === 'exact') {
    const reply = { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { flood: true } }, pad: '' }
    reply.pad = 'x'.repeat(size - Buffer.byteLength(JSON.stringify(reply)))
    return process.stdout.write(`${JSON.stringify(reply)}\n`)
  }
  if (mode === 'huge') return process.stdout.write(`${'x'.repeat(size)}\n`)
  if (mode === 'many') {
    const line = `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { pad: 'z'.repeat(1024 - 75) } })}\n`
    let left = size
    const chunk = () => {
      while (left > 0) {
        const piece = line.slice(0, Math.min(line.length, left))
        left -= piece.length
        if (!process.stdout.write(piece)) return process.stdout.once('drain', chunk)
      }
    }
    return chunk()
  }
  if (mode === 'endless') {
    const block = 'y'.repeat(1024)
    setInterval(() => process.stdout.write(block), 1)
  }
}
