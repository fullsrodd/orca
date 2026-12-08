// Starts one long-running "agent" in the rehearsal's v36 daemon under a live session id, then
// detaches; the session keeps running in the daemon like a live agent across an app restart.
// Usage: node rehearse-v36-session.mjs <socket> <token file> <session id>
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'

const [socketPath, tokenPath, sessionId] = process.argv.slice(2)
const token = readFileSync(tokenPath, 'utf8').trim()
const clientId = randomUUID()

function open(role) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let buffer = ''
    socket.on('error', reject)
    socket.on('data', (chunk) => {
      buffer += chunk
      const line = buffer.split('\n')[0]
      if (!buffer.includes('\n')) return
      const hello = JSON.parse(line)
      if (!hello.ok) reject(new Error(`hello ${role}: ${hello.error}`))
      else resolve(socket)
    })
    socket.write(`${JSON.stringify({ type: 'hello', version: 36, token, clientId, role })}\n`)
  })
}

const control = await open('control')
await open('stream')
const id = randomUUID()
const marker = `REHEARSAL-AGENT ${sessionId.split('@@').pop()}`
const command = `while :; do printf '%s %s\\n' "${marker}" "$(date +%H:%M:%S)"; sleep 5; done`
let buffer = ''
control.removeAllListeners('data')
control.on('data', (chunk) => {
  buffer += chunk
  for (const line of buffer.split('\n').slice(0, -1)) {
    const frame = JSON.parse(line)
    if (frame.id !== id) continue
    console.log(frame.ok ? `created ${sessionId} pid=${frame.payload?.pid}` : `failed ${JSON.stringify(frame.error)}`)
    process.exit(frame.ok ? 0 : 1)
  }
  buffer = buffer.slice(buffer.lastIndexOf('\n') + 1)
})
control.write(
  `${JSON.stringify({ id, type: 'createOrAttach', payload: { sessionId, cols: 120, rows: 30, cwd: sessionId.split('::')[1]?.split('@@')[0] ?? '/tmp', command } })}\n`
)
setTimeout(() => {
  console.log('no reply')
  process.exit(1)
}, 15000)
