// stdio MCP server Orca starts for each agent (contributes.mcpServers). Runs on Orca's own Node.
import { createInterface } from 'node:readline'
import { createTools, INSTRUCTIONS } from './tools.mjs'

function inputSchema(tool) {
  return {
    type: 'object',
    properties: tool.schema,
    ...(tool.required ? { required: tool.required } : {}),
    additionalProperties: false
  }
}

/** JSON-RPC ids are strings or numbers; `1` and `"1"` are different requests. */
const idKey = (id) => `${typeof id}:${String(id)}`

/**
 * The JSON-RPC handling, apart from stdio (tests drive it directly). A tools/call gets its own
 * AbortController: `notifications/cancelled` for its id aborts it and its reply is never written.
 * A cancel for an unknown or finished id is ignored, and one call's cancel never touches another.
 */
export function createServer({ tools = createTools(), write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`) } = {}) {
  const running = new Map()

  async function handle(line) {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const { id, method, params } = request
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') {
        const requestId = params?.requestId
        if (typeof requestId === 'string' || typeof requestId === 'number') {
          running.get(idKey(requestId))?.abort()
        }
      }
      return
    }
    const result = (value) => write({ jsonrpc: '2.0', id, result: value })
    switch (method) {
      case 'initialize':
        result({
          protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'orca-browser', version: '0.1.0' },
          instructions: INSTRUCTIONS
        })
        return
      case 'ping':
        result({})
        return
      case 'tools/list':
        result({
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: inputSchema(tool)
          }))
        })
        return
      case 'tools/call': {
        const tool = tools.find((candidate) => candidate.name === params?.name)
        if (!tool) {
          write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params?.name}` } })
          return
        }
        const key = idKey(id)
        const controller = new AbortController()
        running.set(key, controller)
        try {
          // Accepted but not started: a cancel already read for this id means nothing runs.
          await new Promise((resolve) => setImmediate(resolve))
          if (controller.signal.aborted) {
            return
          }
          let reply
          try {
            reply = await tool.run(params?.arguments ?? {}, { signal: controller.signal })
          } catch (error) {
            reply = { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true }
          }
          // A cancelled request gets no reply (MCP: the receiver SHOULD NOT respond).
          if (!controller.signal.aborted) {
            result(reply)
          }
        } finally {
          if (running.get(key) === controller) running.delete(key)
        }
        return
      }
      default:
        write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } })
    }
  }

  return { handle, running }
}

// Tests import createServer without taking over stdin.
if (process.env.ORCHIMERA_BROWSER_MCP_NO_STDIO !== '1') {
  const server = createServer()
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim()) {
      void server.handle(line)
    }
  })
}
