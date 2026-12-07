// taskgod-ledger: the TaskGod common ledger as agent tools (replaces Orchimera's `orca ledger` CLI).
// Placing is the on-site AI's call; completing/cancelling only asks the owner unless userSaid carries their words.
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { agentContext } from './agent-context.mjs'
import { CASE_MESSAGE_LIMITS, pickCaseMessage, validateCaseBatch } from '../worker/case-ledger.mjs'
import { ledgerSocketPath } from '../worker/ledger-socket.mjs'

function askWorker(request, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(ledgerSocketPath())
    let buffer = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('TaskGod の受け口（Orca のプラグイン）が応答しません'))
    }, timeoutMs)
    socket.setEncoding('utf8')
    socket.on('error', () => {
      clearTimeout(timer)
      reject(new Error('TaskGod の受け口（Orca のプラグイン orchimera-taskgod）が動いていません'))
    })
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end < 0) {
        return
      }
      clearTimeout(timer)
      socket.destroy()
      const reply = JSON.parse(buffer.slice(0, end))
      reply.ok ? resolve(reply) : reject(new Error(reply.error))
    })
  })
}

function who() {
  const env = { ...agentContext(), ...process.env }
  const agent = env.ORCA_LEDGER_AGENT ?? (env.CLAUDECODE ? 'agent:claude' : env.CODEX_SANDBOX || env.CODEX_HOME ? 'agent:codex' : 'agent:orca')
  const session =
    env.ORCA_LEDGER_SESSION ??
    (env.ORCA_TERMINAL_HANDLE ? `orca-terminal:${env.ORCA_TERMINAL_HANDLE}` : env.ORCA_PANE_KEY ? `orca-pane:${env.ORCA_PANE_KEY}` : '')
  if (!session) {
    throw new Error('この会話が Orca のどの端末か分かりません（ORCA_TERMINAL_HANDLE が無い）')
  }
  return { agent: agent.startsWith('agent:') ? agent : `agent:${agent}`, session }
}

function worktreeId() {
  const id = agentContext().ORCA_WORKTREE_ID?.trim()
  if (!id) {
    throw new Error('Orca の workspace の中ではありません（ORCA_WORKTREE_ID が無い）')
  }
  return id
}

const ledger = async (method, path, body, opts = {}) =>
  (await askWorker({ op: 'ledger', method, path, body, ...(opts.actor ? { actor: who() } : {}) })).result
const show = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] })
const str = (description) => ({ type: 'string', description })
const material = {
  type: 'array',
  description: 'What you looked at to decide (at least one): [{ source, ref?, excerpt? }]',
  items: { type: 'object', properties: { source: { type: 'string' }, ref: { type: 'string' }, excerpt: { type: 'string' } }, required: ['source'] }
}

const tools = [
  {
    name: 'ledger_guide',
    description: 'Read how to place work in the TaskGod common ledger (選び方・破れない決まり). Read it before your first placement.',
    schema: {},
    run: async () => show(await ledger('GET', '/guide'))
  },
  {
    name: 'ledger_where',
    description: 'Show which ledger work the current Orca workspace is bound to.',
    schema: {},
    run: async () => {
      const { nativeId } = await askWorker({ op: 'nativeId', worktreeId: worktreeId() })
      const bound = await ledger('GET', `/by-binding?${new URLSearchParams({ platform: 'orchimera', native_id: nativeId })}`)
      return show(
        Array.isArray(bound) && bound.length
          ? bound.map((b) => `${b.item_id}  ${b.state}  ${b.title}`).join('\n')
          : `この workspace（${nativeId}）はまだ台帳に置かれていません。ledger_search で同じ仕事を探し、ledger_place（kind=bindTo, bindWorkspace=true）で結ぶか、kind=createWork で新しく置いてから結びます。`
      )
    }
  },
  {
    name: 'ledger_search',
    description: 'Search the ledger for work that may already exist before placing new work.',
    schema: { query: str('Words to search'), limit: { type: 'number' } },
    required: ['query'],
    run: async ({ query, limit }) =>
      show(await ledger('GET', `/search?${new URLSearchParams({ q: query, limit: String(limit ?? 20) })}`))
  },
  {
    name: 'ledger_get',
    description: 'Read one ledger item in full (relations, bindings, executions, decisions).',
    schema: { id: str('Ledger item id') },
    required: ['id'],
    run: async ({ id }) => show(await ledger('GET', `/items/${encodeURIComponent(id)}`))
  },
  {
    name: 'ledger_place',
    description:
      'Place work in the ledger the way you judge right here: createWork, addChild, setParent, executionOf, bindTo, dependsOn, sameAs, or notRecorded. Always give reason and material. Similar names alone do not make two things the same.',
    schema: {
      kind: { type: 'string', enum: ['createWork', 'addChild', 'setParent', 'executionOf', 'bindTo', 'dependsOn', 'sameAs', 'notRecorded'] },
      item: str('Ledger item this placement is about'),
      target: str('Other item (sameAs, dependsOn)'),
      parent: str('Parent item (addChild, setParent)'),
      title: str('Title of new work (createWork, addChild)'),
      outcome: str('What done looks like'),
      description: str('Details'),
      project: { type: 'boolean', description: 'New work is a project' },
      ongoing: { type: 'boolean', description: 'New work never finishes' },
      bindWorkspace: { type: 'boolean', description: 'bindTo: bind the current Orca workspace' },
      platform: str('bindTo: platform of something else'),
      nativeId: str('bindTo: its id there'),
      url: str('bindTo: its URL'),
      runKind: str('executionOf: e.g. claude-session or codex-session'),
      externalRef: str('executionOf: this run\'s ref; defaults to this conversation'),
      continues: str('executionOf: ref of the run this continues'),
      execState: str('executionOf: queued|running|needsInput|succeeded|failed|stopped|unknown'),
      summary: str('executionOf: one-line summary'),
      depType: str('dependsOn: dependency type'),
      reason: str('Why you placed it this way'),
      material,
      confidence: { type: 'string', enum: ['low', 'medium', 'high'] }
    },
    required: ['kind', 'reason', 'material'],
    run: async (p) => {
      const actor = who()
      let binding
      if (p.kind === 'bindTo') {
        binding = p.bindWorkspace
          ? { platform: 'orchimera', native_id: (await askWorker({ op: 'nativeId', worktreeId: worktreeId() })).nativeId, url: p.url }
          : { platform: p.platform ?? '', native_id: p.nativeId ?? '', url: p.url }
      }
      const work = p.title
        ? {
            title: p.title,
            ...(p.outcome ? { outcome: p.outcome } : {}),
            ...(p.description ? { description: p.description } : {}),
            ...(p.ongoing ? { lifecycle: 'ongoing' } : {}),
            ...(p.project ? { kindHints: ['project'] } : {})
          }
        : undefined
      const execution = p.runKind
        ? {
            run_kind: p.runKind,
            external_ref: p.externalRef ?? actor.session,
            continues_external_ref: p.continues,
            state: p.execState,
            summary: p.summary,
            session: actor.session
          }
        : undefined
      const body = {
        kind: p.kind,
        item_id: p.item,
        target_id: p.target,
        parent_id: p.parent,
        work,
        binding,
        execution,
        dependency: p.depType ? { type: p.depType } : undefined,
        reason: p.reason,
        material: p.material,
        confidence: p.confidence
      }
      return show(await ledger('POST', '/place', body, { actor: true }))
    }
  },
  {
    name: 'ledger_state',
    description:
      'Change the state of ledger work. done/cancelled/rejected only asks the owner for confirmation, unless userSaid carries the owner\'s own words saying so.',
    schema: {
      task: str('Ledger item id'),
      state: { type: 'string', enum: ['proposed', 'open', 'active', 'waiting', 'done', 'cancelled', 'rejected'] },
      userSaid: str("The owner's exact words, only when they said it"),
      reason: str('Why')
    },
    required: ['task', 'state'],
    run: async ({ task, state, userSaid, reason }) => {
      const result = await ledger('POST', `/items/${encodeURIComponent(task)}/state`, { state, user_said: userSaid, reason }, { actor: true })
      return show(
        result?.needs_confirmation
          ? `本人に確認を出しました（状態は ${result.state} のまま）`
          : result?.changed
            ? `状態: ${result.state}`
            : `変わりません（${result?.state}）`
      )
    }
  },
  {
    name: 'ledger_ask',
    description: 'Ask the owner a question about ledger work, with up to six options (answered in TaskGod, Orca or the phone).',
    schema: {
      task: str('Ledger item id'),
      question: str('The question'),
      options: { type: 'array', items: { type: 'string' } },
      recommended: str('The option you recommend'),
      kind: { type: 'string', enum: ['choice', 'confirmCompletion', 'confirmCancel', 'confirmSameAs', 'free'] },
      context: str('Background the owner needs')
    },
    required: ['task', 'question'],
    run: async ({ task, question, options, recommended, kind, context }) =>
      show(
        await ledger(
          'POST',
          `/items/${encodeURIComponent(task)}/asks`,
          {
            question,
            kind,
            context,
            options: options?.length ? options.map((label) => ({ label, ...(label === recommended ? { recommended: true } : {}) })) : undefined
          },
          { actor: true }
        )
      )
  },
  {
    name: 'ledger_run',
    description: 'Update an execution you already recorded (state and one-line summary).',
    schema: {
      ref: str('External ref of the run; defaults to this conversation'),
      state: { type: 'string', enum: ['queued', 'running', 'needsInput', 'succeeded', 'failed', 'stopped', 'unknown'] },
      summary: str('One-line summary')
    },
    run: async ({ ref, state, summary }) =>
      show(await ledger('PATCH', `/executions/${encodeURIComponent(ref ?? who().session)}`, { state, summary }))
  },
  {
    name: 'ledger_note',
    description: 'Leave a note or progress on ledger work.',
    schema: {
      task: str('Ledger item id'),
      text: str('The note'),
      kind: { type: 'string', enum: ['comment', 'progress_update', 'resolution', 'blocked'] }
    },
    required: ['task', 'text'],
    run: async ({ task, text, kind }) => {
      await ledger('POST', `/items/${encodeURIComponent(task)}/notes`, { text, kind }, { actor: true })
      return show('残しました')
    }
  },
  {
    name: 'ledger_artifact',
    description: 'Attach an artifact (draft, file, PR, commit, branch, url) to ledger work.',
    schema: {
      task: str('Ledger item id'),
      kind: { type: 'string', enum: ['draft', 'file', 'pullRequest', 'commit', 'branch', 'url', 'other'] },
      title: str('Title'),
      ref: str('Path or URL')
    },
    required: ['task', 'kind', 'title', 'ref'],
    run: async ({ task, kind, title, ref }) =>
      show(await ledger('POST', `/items/${encodeURIComponent(task)}/artifacts`, { kind, title, ref }, { actor: true }))
  },
  {
    name: 'dot_cases_submit',
    description:
      'Hand mail and chat messages you read (e.g. with the chathub MCP) to the case ledger. Each message: source (chat|mail), key (thread or room id), messageId, at (epoch ms or ISO time), fromMe (true/false), text (the original text); optional title, sender, account, link. ' +
      `At most ${CASE_MESSAGE_LIMITS.perCall} per call. Invalid ones are rejected with reasons, valid ones are taken; sending the same message again adds nothing. ` +
      'States or classifications you add are ignored: this only records what was said.',
    schema: {
      messages: {
        type: 'array',
        description: 'The messages, as read',
        items: {
          type: 'object',
          properties: {
            source: { type: 'string', enum: ['chat', 'mail'] },
            key: str('Thread id (mail) or room id (chat)'),
            messageId: str('The message id'),
            at: { type: ['number', 'string'], description: 'When it was sent: epoch ms or an ISO time' },
            fromMe: { type: 'boolean', description: 'true when the owner wrote it' },
            text: str('The original text'),
            title: str('Subject or room name'),
            sender: str('Who wrote it'),
            account: str('The owner account it was read from'),
            link: str('Link to the message'),
            addressedToUser: {
              type: 'boolean',
              description: 'Whether the source says it was addressed to the owner. Stored only as an unverified claim; it never triggers a notice.'
            }
          },
          required: ['source', 'key', 'messageId', 'at', 'fromMe', 'text']
        }
      }
    },
    required: ['messages'],
    run: async ({ messages }) => show(await submitCases(askWorker, messages))
  },
  {
    name: 'ledger_attention',
    description: 'List what waits for the owner: questions, AI proposals and AI placements to review.',
    schema: {},
    run: async () => show(await ledger('GET', '/attention'))
  }
]

/**
 * Checks here, then the worker checks again and stores; the worker must answer (a stopped worker is
 * an error, never "0 taken"). Rejections carry the original index and reasons, never the text.
 */
export async function submitCases(ask, messages) {
  const checked = validateCaseBatch(messages)
  if (checked.error) {
    throw new Error(checked.error)
  }
  const reply = await ask({ op: 'cases_submit', messages: checked.accepted.map((item) => pickCaseMessage(messages[item.index])) })
  if (
    !reply?.ok ||
    typeof reply.accepted !== 'number' ||
    typeof reply.added !== 'number' ||
    !Array.isArray(reply.notTaken) ||
    !Array.isArray(reply.rejected) ||
    typeof reply.cases !== 'number'
  ) {
    throw new Error('案件台帳が答えませんでした（TaskGod の受け口を確かめてください）')
  }
  const original = (index) => checked.accepted[index]?.index ?? -1
  const rejected = [
    ...checked.rejected,
    ...reply.rejected.map((item) => ({ index: original(item.index), reasons: item.reasons }))
  ].sort((a, b) => a.index - b.index)
  const notTaken = reply.notTaken.map((item) => ({ index: original(item.index), reason: item.reason }))
  // accepted: passed the checks; added: new in the ledger; notTaken: passed but added nothing.
  return {
    accepted: reply.accepted,
    added: reply.added,
    updated: reply.updated ?? 0,
    notTaken: notTaken.length,
    notTakenReasons: notTaken,
    rejected: rejected.length,
    reasons: rejected,
    cases: reply.cases,
    // addressedToUser values are kept as unverified claims, never as the owner's verified identity.
    addressedToUserClaims: reply.addressedToUserClaims ?? { count: 0, status: 'unverified' }
  }
}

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
  if (id === undefined || id === null) {
    return
  }
  const result = (value) => write({ jsonrpc: '2.0', id, result: value })
  if (method === 'initialize') {
    result({
      protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'taskgod-ledger', version: '0.1.0' },
      instructions:
        'TaskGod common ledger. When your work matters as the owner\'s work: ledger_where first; if unbound, ledger_search then ledger_place. Record this session with kind=executionOf. Never mark done/cancelled yourself; ledger_state only asks unless userSaid has the owner\'s words.'
    })
  } else if (method === 'ping') {
    result({})
  } else if (method === 'tools/list') {
    result({
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object', properties: t.schema, ...(t.required ? { required: t.required } : {}) }
      }))
    })
  } else if (method === 'tools/call') {
    const tool = tools.find((t) => t.name === params?.name)
    if (!tool) {
      write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params?.name}` } })
      return
    }
    const args = params?.arguments ?? {}
    // A missing required id would otherwise reach the ledger as the literal path "undefined".
    const missing = (tool.required ?? []).filter((key) => args[key] === undefined || args[key] === null || args[key] === '')
    if (missing.length) {
      result({ content: [{ type: 'text', text: `必須の引数がありません: ${missing.join(', ')}` }], isError: true })
      return
    }
    try {
      result(await tool.run(args))
    } catch (error) {
      result({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true })
    }
  } else {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } })
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim()) {
    void handle(line)
  }
})
