// Chrome starts this (through the launcher the worker writes) for the Orchimera extension. It only
// pipes frames between Chrome and the worker's relay socket; both sides speak Chrome's framing.
import { createConnection } from 'node:net'
import { encodeFrame } from '../shared/chrome-frames.mjs'

const argv = process.argv.slice(2)
const socketIndex = argv.indexOf('--socket')
const socketPath = socketIndex === -1 ? undefined : argv[socketIndex + 1]
// Chrome passes the caller's origin as the first argument on macOS and Linux.
const origin = argv.find((arg) => arg.startsWith('chrome-extension://')) ?? ''
if (!socketPath) {
  process.exit(2)
}
let finished = false
const finish = () => {
  if (!finished) {
    finished = true
    process.exit(0)
  }
}
const socket = createConnection(socketPath)
// The worker is not running: exit at once; the extension retries every minute.
socket.once('error', finish)
socket.once('close', finish)
socket.once('connect', () => {
  socket.write(encodeFrame({ type: 'host', origin, parentPid: process.ppid }))
  process.stdin.pipe(socket)
  socket.pipe(process.stdout)
})
process.stdin.once('end', () => {
  socket.end()
  finish()
})
