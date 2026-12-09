const ID = /^[A-Za-z0-9_-]{1,128}$/
const STATES = new Set(['open', 'active', 'waiting', 'done', 'cancelled', 'rejected'])

const id = (value, label) => {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`${label}が不正です`)
  return value
}

const activeWorkspace = async (orca) => {
  const context = await orca.host.call('workspace.readContext', {})
  if (!context?.workspaceId) throw new Error('ワークスペースを開いてください')
  return context.workspaceId
}

export function ledgerPanelHandlers(orca, client) {
  return {
    'ledger.overview': async () => ({ overview: await client.request('GET', '/overview') }),
    'ledger.workspaces': async () => ({ workspaces: await client.request('GET', '/bindings?platform=orchimera') }),
    'ledger.context': async (input) => ({
      context: await client.request('GET', `/context?${new URLSearchParams({ item: id(input?.itemId, '仕事ID') })}`)
    }),
    'ledger.action': async (input) => {
      if (input?.type === 'answer') {
        if (typeof input.label !== 'string' || !input.label || input.label.length > 200) throw new Error('回答が不正です')
        return { result: await client.request('POST', `/asks/${id(input.askId, '確認ID')}/answer`, { body: { label: input.label }, asPerson: true }) }
      }
      if (input?.type === 'revoke') {
        return { result: await client.request('POST', `/decisions/${id(input.decisionId, '判断ID')}/revoke`, { body: { reason: '本人がOrchimeraで取り消した' }, asPerson: true }) }
      }
      if (input?.type === 'confirm') {
        return { result: await client.request('POST', `/relations/${id(input.relationId, '関係ID')}/confirm`, { body: {}, asPerson: true }) }
      }
      if (input?.type === 'state') {
        if (!STATES.has(input.state)) throw new Error('状態が不正です')
        return { result: await client.request('POST', `/items/${id(input.itemId, '仕事ID')}/state`, { body: { state: input.state }, asPerson: true }) }
      }
      throw new Error('操作が不正です')
    },
    'ledger.consult': async (input) => {
      const itemId = id(input?.itemId, '仕事ID')
      const context = await client.request('GET', `/context?${new URLSearchParams({ item: itemId })}`)
      const work = Array.isArray(context?.items) ? context.items.find((item) => item?.id === itemId) : null
      if (!work) throw new Error('仕事を読めませんでした')
      const prompt = [
        'TaskGodの次の仕事について相談します。台帳の同じ仕事を進め、必要な判断と実行をしてください。',
        `仕事ID: ${itemId}`,
        `題名: ${String(work.title ?? '').slice(0, 300)}`,
        work.outcome ? `完了条件: ${String(work.outcome).slice(0, 1000)}` : '',
        work.description ? `内容: ${String(work.description).slice(0, 1500)}` : ''
      ].filter(Boolean).join('\n')
      const launched = await orca.host.call('agent.launch', {
        workspaceId: await activeWorkspace(orca),
        agent: input?.agent === 'codex' ? 'codex' : 'claude',
        prompt
      })
      return { terminalId: launched.terminalId }
    },
    'ledger.url': async (input) => ({ url: await client.webUrl(`/ledger?item=${id(input?.itemId, '仕事ID')}`) }),
    'ledger.settings.read': async () => ({ status: await client.status() }),
    'ledger.settings.save': async (input) => {
      await client.configure(input)
      return { status: await client.status() }
    }
  }
}

export function registerLedgerPanel(orca, client) {
  for (const [name, handler] of Object.entries(ledgerPanelHandlers(orca, client))) {
    orca.panels.handle(name, handler)
  }
}
