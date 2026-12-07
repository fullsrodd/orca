import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

const server = new URL('../../plugins/orchimera-sources/mcp/server.mjs', import.meta.url)

function startServer(home) {
  const child = spawn(process.execPath, [server.pathname], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, HOME: home }
  })
  const lines = createInterface({ input: child.stdout })
  const responses = []
  lines.on('line', (line) => responses.push(JSON.parse(line)))
  return {
    child,
    async request(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`)
      while (!responses.some((response) => response.id === message.id)) {
        await once(lines, 'line')
      }
      return responses.find((response) => response.id === message.id)
    },
    close() {
      child.stdin.end()
    }
  }
}

test('MCP exposes only read-only source analysis tools and leaves Bot memory unchanged', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orchimera-sources-home-'))
  const memory = join(home, '.orca', 'bots', 'dot', 'memory')
  mkdirSync(memory, { recursive: true })
  const memoryFile = join(memory, 'MEMORY.md')
  writeFileSync(memoryFile, '# tmp copy\nunchanged\n')
  const mcp = startServer(home)
  try {
    const initialized = await mcp.request({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    })
    assert.equal(initialized.result.serverInfo.name, 'orchimera-sources')
    assert.match(initialized.result.instructions, /existing chathub MCP/i)
    assert.match(initialized.result.instructions, /does not send/i)

    const listed = await mcp.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const names = listed.result.tools.map((tool) => tool.name)
    assert.deepEqual(names, [
      'sources_prepare_chats',
      'sources_prepare_mail',
      'sources_analyze_chat',
      'sources_analyze_mail',
      'sources_build_proactive_material',
      'sources_deduplicate_materials'
    ])
    assert.equal(names.some((name) => /send|reply|mark|write/i.test(name)), false)

    const called = await mcp.request({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'sources_analyze_chat',
        arguments: {
          roomId: '!a:x',
          ownerId: '@owner:x',
          complete: true,
          input: [
            {
              id: '$1',
              sender: '@other:x',
              timestamp: 100,
              body: '返答をお願いします'
            }
          ]
        }
      }
    })
    assert.equal(called.result.structuredContent.state, 'pending')
    assert.equal(called.result.structuredContent.upstreamComplete, false)
    assert.equal(readFileSync(memoryFile, 'utf8'), '# tmp copy\nunchanged\n')
  } finally {
    mcp.close()
    rmSync(home, { recursive: true, force: true })
  }
})
