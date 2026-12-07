// Line-JSON link from the MCP server to the plugin worker (notifications, status, the person's Chrome).
import { createConnection } from 'node:net'
import { workerSocketPath } from '../shared/socket-path.mjs'

/**
 * options.signal: on abort this side stops waiting and closes its own connection. The worker keeps
 * whatever it was doing (a handoff stays with the person); only the reply is dropped.
 */
export function askWorker(request, timeoutMs = 5_000, options = {}) {
  return new Promise((resolve) => {
    const signal = options.signal
    if (signal?.aborted) {
      resolve({ ok: false, code: 'request_cancelled', error: 'The request was cancelled.' })
      return
    }
    const socket = createConnection(workerSocketPath())
    let buffer = ''
    const onAbort = () => done({ ok: false, code: 'request_cancelled', error: 'The request was cancelled.' })
    signal?.addEventListener('abort', onAbort, { once: true })
    const done = (value) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      socket.destroy()
      resolve(value)
    }
    // The worker is optional: without it the tools still drive Orca's browser.
    const timer = setTimeout(() => done({ ok: false, error: 'worker timeout' }), timeoutMs)
    socket.on('error', () => done({ ok: false, error: 'worker unavailable' }))
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end >= 0) {
        try {
          done(JSON.parse(buffer.slice(0, end)))
        } catch {
          done({ ok: false, error: 'bad worker reply' })
        }
      }
    })
  })
}

export class ChromeError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** One Chrome relay call through the worker; throws with the worker's error code. */
export async function askChrome(method, params = {}, timeoutMs = 120_000, options = {}) {
  const reply = await askWorker({ op: 'chrome', method, params }, timeoutMs, options)
  if (!reply?.ok) {
    throw new ChromeError(reply?.code ?? 'browser_relay_unavailable', reply?.error ?? 'The Chrome relay did not answer.')
  }
  return reply.result
}
