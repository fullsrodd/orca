// One owner RPC call to a running Orca, over the socket its CLI uses (line-delimited JSON).
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'

export function callOrca(userData, method, params = {}) {
  const meta = JSON.parse(readFileSync(join(userData, 'orca-runtime.json'), 'utf8'))
  const unix = meta.transports.find((t) => t.kind === 'unix')
  return new Promise((resolve, reject) => {
    const socket = createConnection(unix.endpoint)
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 'r1', authToken: meta.authToken, method, params })}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (!line.trim()) continue
        const frame = JSON.parse(line)
        if ('_keepalive' in frame) continue
        socket.end()
        if (frame.ok === false) reject(new Error(`${method}: ${JSON.stringify(frame.error)}`))
        else resolve(frame.result)
      }
    })
    socket.on('error', reject)
  })
}

/** The same call made from Orca's own window (owner actions such as bots.create), over its CDP port. */
export async function rendererCall(port, method, params = {}) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html')) ?? targets.find((t) => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  const expression = `window.api.runtime.call(${JSON.stringify({ method, params })})`
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  const reply = await new Promise((resolve) => ws.addEventListener('message', (event) => resolve(JSON.parse(event.data))))
  ws.close()
  const frame = reply.result?.result?.value
  if (!frame || frame.ok === false) {
    throw new Error(`${method}: ${JSON.stringify(frame?.error ?? reply.result?.exceptionDetails ?? reply)}`)
  }
  return frame.result
}
