#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const [root, portText] = process.argv.slice(2)
const port = Number(portText)
if (!root || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('usage: rehearse-taskgod-server.mjs <rehearsal root> <port>')
}

const logPath = join(root, 'taskgod-requests.jsonl')
const responseFor = (url) => {
  if (url === '/api/tasks') return []
  if (url === '/api/ledger/attention') return { attention: [] }
  if (url === '/api/ledger/overview') return { graph: { nodes: {}, children: {} }, projectIds: [] }
  if (url.startsWith('/api/ledger/bindings?')) return []
  return {}
}

const server = createServer((request, response) => {
  appendFileSync(logPath, `${JSON.stringify({ method: request.method, url: request.url })}\n`)
  if (request.method !== 'GET') {
    response.writeHead(409, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: 'writes are disabled in the cutover rehearsal' }))
    return
  }
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(responseFor(request.url ?? '/')))
})

server.listen(port, '127.0.0.1', () => {
  writeFileSync(join(root, 'taskgod-server.pid'), `${process.pid}\n`)
  writeFileSync(join(root, 'taskgod-server.ready'), `${port}\n`)
})

const stop = () => server.close(() => process.exit(0))
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
