// A made-up TaskGod ledger API on 127.0.0.1 for the work panel tests: GET /api/ledger/context and
// /api/ledger/overview only (anything else is 404 and recorded). Nothing here is the owner's data.
// mode: 'bound' | 'unbound' | 'http500' | 'unauthorized' | 'invalid' | 'overview500' | 'overviewInvalid' | 'custom'
// (answers setContextBody's body). setErrorBody(text) replaces the error text of http500 and overview500.
import { createServer } from 'node:http'

export const HOSTILE_TITLE = '<script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 2">架空の仕事'

export function boundContext(nativeId) {
  return {
    kind: 'LedgerContext',
    matchedBy: 'binding',
    focusItemId: 'w1',
    boundItemIds: ['w1', 'w2'],
    items: [
      {
        id: 'w1',
        kind: 'work',
        title: HOSTILE_TITLE,
        state: 'active',
        description: '架空の説明 <b>太字ではない</b>',
        due: '2026-12-10T09:00:00+09:00',
        plannedStart: '2026-12-05',
        openAsks: 1,
        asks: [
          { id: 'a1', question: '架空の確認 <script>alert(1)</script>', kind: 'choice', options: [{ label: 'はい' }, { label: 'いいえ' }] },
          { id: 'a0', question: '答え済みの確認', kind: 'choice', options: [], answer: { label: 'はい' } }
        ],
        executions: [{ id: 'r1', attempt: 1, runKind: 'claude-session', agent: 'agent:claude', state: 'running', startedAt: '2026-12-04T01:00:00Z', summary: '架空の実行' }],
        nativeIdSeen: nativeId
      },
      { id: 'w2', kind: 'work', title: '同じワークスペースの別の仕事', state: 'open' }
    ]
  }
}

export const overview = {
  compiledAt: '2026-12-04T00:00:00Z',
  projectIds: [],
  graph: {
    nodes: {
      w1: { id: 'w1', kind: 'work', title: HOSTILE_TITLE, state: 'active' },
      c1: { id: 'c1', kind: 'work', title: '子の仕事（架空）', state: 'open', due: '2026-12-06T10:00:00+09:00' },
      c2: { id: 'c2', kind: 'work', title: '完了した子', state: 'done', due: '2026-12-05T10:00:00+09:00' },
      x1: { id: 'x1', kind: 'work', title: '関係ない仕事', state: 'open', due: '2026-12-04T10:00:00+09:00' }
    },
    children: { w1: ['c1', 'c2'] },
    parents: { c1: ['w1'], c2: ['w1'] },
    roots: ['w1', 'x1'],
    paths: {},
    rollup: {}
  },
  attention: {
    asks: [
      { workId: 'c1', askId: 'a2', question: '子の仕事の確認（架空）' },
      { workId: 'x1', askId: 'a3', question: '関係ない確認' }
    ],
    proposals: [],
    proposedWork: []
  }
}

export async function startLedgerStub({ token, mode = 'bound' }) {
  const requests = []
  let current = mode
  let errorBody = null
  let customContext = null
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://stub')
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization ?? null })
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (req.headers.authorization !== `Bearer ${token}`) return json(401, { error: 'unauthorized', code: 'unauthorized' })
    if (req.method !== 'GET') return json(405, { error: 'read only stub' })
    if (url.pathname === '/api/ledger/context') {
      if (current === 'http500') return json(500, { error: errorBody ?? `内部エラー（token=${token}）`, code: 'internal' })
      if (current === 'custom') return json(200, customContext)
      if (current === 'unauthorized') return json(401, { error: 'unauthorized', code: 'unauthorized' })
      if (current === 'invalid') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>not json</html>')
      if (current === 'unbound') return json(200, { kind: 'LedgerContext', matchedBy: 'none', boundItemIds: [], items: [] })
      return json(200, boundContext(url.searchParams.get('native_id')))
    }
    if (url.pathname === '/api/ledger/overview') {
      if (current === 'overview500') return json(503, { error: errorBody ?? `busy（token=${token}）`, code: errorBody ?? 'busy' })
      if (current === 'overviewInvalid') return json(200, { graph: 'nope' })
      return json(200, overview)
    }
    return json(404, { error: 'not found' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    api: `http://127.0.0.1:${server.address().port}`,
    requests,
    setMode: (next) => {
      current = next
    },
    setErrorBody: (text) => {
      errorBody = text
    },
    setContextBody: (body) => {
      customContext = body
    },
    close: () => new Promise((resolve) => server.close(resolve))
  }
}
