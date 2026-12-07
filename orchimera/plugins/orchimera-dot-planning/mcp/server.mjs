import { createInterface } from 'node:readline'
import { planCaseTransition, reconcileTrackedItem } from './item-planning.mjs'

const show = (value) => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  structuredContent: value
})

const tools = [
  {
    name: 'dot_plan_case_transition',
    description:
      'orchimera-sourcesで根拠確認済みの材料を、公式Orca Bot Itemの状態案へ変換する。itemAction=add_then_setはPlannedまたはIn progressで作成後にWaitingまたはNeeds youへ設定する。通信・通知・Item更新・Bot memory更新はしない。分類は呼び出し側が行い、この道具は根拠と状態規則だけを強制する。',
    inputSchema: {
      type: 'object',
      properties: {
        material: { type: 'object', description: 'sources_build_proactive_materialの結果' },
        disposition: {
          type: 'string',
          enum: ['needs_user', 'external_wait', 'owned_work', 'alert', 'fyi', 'done']
        },
        title: { type: 'string' },
        comment: { type: 'string' },
        currentStatus: {
          type: 'string',
          enum: ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']
        },
        wait: { type: 'string', description: 'external_waitで待つ相手・出来事' },
        track: { type: 'boolean', description: 'alertをItemでも追跡する場合だけtrue' },
        decision: {
          type: 'object',
          description: 'needs_userの質問・選択肢・推奨番号',
          properties: {
            question: { type: 'string' },
            options: { type: 'array', items: { type: 'object' } },
            recommended: { type: 'integer' }
          }
        }
      },
      required: ['material', 'disposition']
    },
    run: planCaseTransition
  },
  {
    name: 'dot_reconcile_tracked_item',
    description:
      '公式Bot Itemとリンク済み担当workerの観測結果から、追跡の次の一手を返す。unverifiableを終了扱いせず、doneMeansSatisfiedが明示されない限り完了にしない。Itemやworkerは変更しない。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['planned', 'working', 'waiting', 'needs_you', 'done', 'canceled']
        },
        workers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              state: {
                type: 'string',
                enum: ['working', 'unknown', 'completed', 'failed', 'stopped']
              }
            },
            required: ['state']
          }
        },
        doneMeansSatisfied: { type: 'boolean' },
        externalWait: { type: 'string' },
        decision: { type: 'object' }
      },
      required: ['status']
    },
    run: reconcileTrackedItem
  }
]

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

async function handle(line) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const { id, method, params } = request
  if (id === undefined || id === null) return
  const result = (value) => write({ jsonrpc: '2.0', id, result: value })
  if (method === 'initialize') {
    result({
      protocolVersion:
        typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'orchimera-dot-planning', version: '0.1.0' },
      instructions:
        'Use orchimera-sources and the existing Chathub MCP to read evidence. This server only proposes official Orca Bot Item transitions. It never fetches, sends, notifies, edits Bot Items, writes Bot memory, or decides that an unverifiable worker exited.'
    })
  } else if (method === 'ping') {
    result({})
  } else if (method === 'tools/list') {
    result({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
  } else if (method === 'tools/call') {
    const tool = tools.find((entry) => entry.name === params?.name)
    if (!tool) {
      write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params?.name}` } })
      return
    }
    try {
      result(show(await tool.run(params?.arguments ?? {})))
    } catch (error) {
      result({
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true
      })
    }
  } else {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } })
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim()) void handle(line)
})
