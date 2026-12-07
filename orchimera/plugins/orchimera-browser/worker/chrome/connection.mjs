// One extension (one Chrome profile) over the relay socket: handshake, liveness, requests.
import { encodeFrame, FrameReader } from '../../shared/chrome-frames.mjs'
import {
  BrowserError,
  CAPABILITIES,
  CDP_TIMEOUT_MS,
  EXPECTED_ORIGIN,
  MAX_INBOUND_BYTES,
  MAX_OUTBOUND_BYTES,
  PING_INTERVAL_MS,
  PING_TIMEOUT_MS,
  PROTOCOL_VERSION,
  readInbound
} from './protocol.mjs'

export class ChromeConnection {
  constructor(socket, events, options = {}) {
    this.socket = socket
    this.events = events
    this.options = options
    this.hello = null
    this.capabilities = []
    this.hostParentPid = null
    this.closed = false
    this.nextId = 1
    this.pending = new Map()
    this.reader = new FrameReader(MAX_INBOUND_BYTES)
    this.lastHeardAt = Date.now()
    socket.on('data', (chunk) => this.receive(chunk))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
    const timeout = options.pingTimeoutMs ?? PING_TIMEOUT_MS
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastHeardAt > timeout) {
        options.log?.('[chrome] extension stopped answering; closing its connection.')
        this.close()
        return
      }
      this.send({ type: 'ping' })
    }, options.pingIntervalMs ?? PING_INTERVAL_MS)
    this.pingTimer.unref?.()
  }

  send(message) {
    if (this.closed) {
      return false
    }
    const frame = encodeFrame(message)
    if (frame.byteLength - 4 > MAX_OUTBOUND_BYTES) {
      return false
    }
    this.socket.write(frame)
    return true
  }

  /** A CDP command on one tab; the extension attaches its debugger on demand. */
  cdp(tab, method, params = {}, sessionId) {
    return this.call((id) => ({ type: 'cdp', id, tab, method, params, ...(sessionId ? { sessionId } : {}) }))
  }

  request(fields) {
    return this.call((id) => ({ type: 'request', id, ...fields }))
  }

  close() {
    if (this.closed) {
      return
    }
    this.closed = true
    clearInterval(this.pingTimer)
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new BrowserError('browser_relay_unavailable', 'Chrome との接続が切れました。'))
    }
    this.pending.clear()
    this.socket.destroy()
    this.events.onClose(this)
  }

  call(build) {
    if (this.closed) {
      return Promise.reject(new BrowserError('browser_relay_unavailable', 'Chrome とつながっていません。'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BrowserError('browser_timeout', 'Chrome が30秒以内に答えませんでした。'))
      }, this.options.cdpTimeoutMs ?? CDP_TIMEOUT_MS)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      if (!this.send(build(id))) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new BrowserError('browser_error', 'The command is too large to send to Chrome.'))
      }
    })
  }

  receive(chunk) {
    let frames
    try {
      frames = this.reader.push(chunk)
    } catch (error) {
      this.options.log?.(`[chrome] dropped a bad frame: ${error.message}`)
      this.close()
      return
    }
    for (const frame of frames) {
      this.lastHeardAt = Date.now()
      this.handleFrame(frame)
      if (this.closed) {
        return
      }
    }
  }

  handleFrame(frame) {
    // The native host announces the calling extension before piping; Chrome already checked it.
    if (frame?.type === 'host' && typeof frame.origin === 'string') {
      if (frame.origin !== EXPECTED_ORIGIN) {
        this.options.log?.(`[chrome] refused a host for ${frame.origin}`)
        this.close()
        return
      }
      const pid = frame.parentPid
      this.hostParentPid = Number.isInteger(pid) && pid > 1 ? pid : null
      this.hostSeen = true
      return
    }
    const message = readInbound(frame)
    if (!message) {
      return
    }
    if (message.type === 'hello') {
      this.handleHello(message)
      return
    }
    if (!this.hello) {
      return
    }
    if (message.type === 'cdp.result' || message.type === 'result') {
      this.settle(message)
      return
    }
    this.events.onMessage(this, message)
  }

  handleHello(hello) {
    // Only a native host started by Chrome for our extension may speak for a profile.
    if (!this.hostSeen) {
      this.close()
      return
    }
    if (hello.protocol !== PROTOCOL_VERSION) {
      this.send({ type: 'reject', reason: hello.protocol > PROTOCOL_VERSION ? 'update-orchimera' : 'update-extension' })
      this.socket.end()
      return
    }
    this.hello = hello
    this.capabilities = hello.capabilities.filter((c) => CAPABILITIES.includes(c))
    this.send({ type: 'welcome', protocol: PROTOCOL_VERSION, capabilities: this.capabilities })
    this.events.onHello(this, hello)
  }

  settle(message) {
    const pending = this.pending.get(message.id)
    if (!pending) {
      return
    }
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) {
      pending.reject(new BrowserError(message.error.code ?? 'browser_error', String(message.error.message ?? 'Chrome error')))
      return
    }
    pending.resolve(message.result ?? {})
  }
}
