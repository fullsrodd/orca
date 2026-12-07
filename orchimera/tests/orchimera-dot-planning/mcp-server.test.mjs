import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

const server = new URL('../../plugins/orchimera-dot-planning/mcp/server.mjs', import.meta.url)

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
      while (!responses.some((response) => response.id === message.id)) await once(lines, 'line')
      return responses.find((response) => response.id === message.id)
    },
    close() {
      child.stdin.end()
    }
  }
}

test('MCP exposes pure planning tools and leaves Bot files unchanged', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orchimera-dot-planning-home-'))
  const bot = join(home, '.orca', 'bots', 'dot')
  mkdirSync(bot, { recursive: true })
  const marker = join(bot, 'MEMORY.md')
  writeFileSync(marker, '# unchanged\n')
  const mcp = startServer(home)
  try {
    const initialized = await mcp.request({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    })
    assert.equal(initialized.result.serverInfo.name, 'orchimera-dot-planning')
    assert.match(initialized.result.instructions, /never fetches, sends, notifies/i)

    const listed = await mcp.request({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(
      listed.result.tools.map((entry) => entry.name),
      ['dot_plan_case_transition', 'dot_reconcile_tracked_item']
    )

    const called = await mcp.request({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'dot_reconcile_tracked_item',
        arguments: { status: 'working', workers: [{ state: 'unknown' }] }
      }
    })
    assert.equal(called.result.structuredContent.status, 'working')
    assert.deepEqual(called.result.structuredContent.reasons, ['worker_unverifiable_not_exited'])
    assert.equal(readFileSync(marker, 'utf8'), '# unchanged\n')
  } finally {
    mcp.close()
    rmSync(home, { recursive: true, force: true })
  }
})
