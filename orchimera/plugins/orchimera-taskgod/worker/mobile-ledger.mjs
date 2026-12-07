// The phone's TaskGod screen (ported from Orchimera's ledger.* runtime methods): read the owner's
// overview, a work's context and the embedded viewer, and send the person's own answers. Reached
// only through the host's `orchimera.request`, which admits `mobile.*` names from a paired phone.
const ID = /^[A-Za-z0-9_-]{1,128}$/
const STATES = new Set(['open', 'rejected'])
const TABS = new Set(['tree', 'deps', 'time', 'attention', 'issues'])

const id = (value, name) => {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(`${name} が不正です`)
  return value
}

export function mobileLedgerHandlers(client) {
  return {
    'mobile.ledger.overview': async () => ({ overview: await client.request('GET', '/overview') }),
    'mobile.ledger.context': async (input) => {
      const query = new URLSearchParams()
      if (input?.itemId) query.set('item', id(input.itemId, 'itemId'))
      if (input?.nativeId) {
        query.set('platform', 'orchimera')
        query.set('native_id', id(input.nativeId, 'nativeId'))
      }
      if (input?.sessionId) query.set('session', id(input.sessionId, 'sessionId'))
      return { context: await client.request('GET', `/context?${query}`) }
    },
    'mobile.ledger.personViewer': async (input) => {
      const query = new URLSearchParams({ all: '1', actions: '1', embedded: '1' })
      if (input?.tab) {
        if (!TABS.has(input.tab)) throw new Error('tab が不正です')
        query.set('tab', input.tab)
      }
      if (input?.item) query.set('item', id(input.item, 'item'))
      if (input?.state !== undefined) query.set('view_state', JSON.stringify(input.state).slice(0, 4000))
      const html = await client.request('GET', `/viewer.html?${query}`)
      return { html: typeof html === 'string' ? html : '' }
    },
    'mobile.ledger.personAction': async (input) => {
      const type = input?.type
      if (type === 'answer') {
        if (typeof input.label !== 'string' || !input.label || input.label.length > 200) throw new Error('label が不正です')
        return { result: await client.request('POST', `/asks/${id(input.askId, 'askId')}/answer`, { body: { label: input.label }, asPerson: true }) }
      }
      if (type === 'revoke') {
        return { result: await client.request('POST', `/decisions/${id(input.decisionId, 'decisionId')}/revoke`, { body: { reason: '本人がOrchimeraスマホアプリで取り消した' }, asPerson: true }) }
      }
      if (type === 'confirm') {
        return { result: await client.request('POST', `/relations/${id(input.relationId, 'relationId')}/confirm`, { body: {}, asPerson: true }) }
      }
      if (type === 'state') {
        if (!STATES.has(input.state)) throw new Error('state が不正です')
        return { result: await client.request('POST', `/items/${id(input.itemId, 'itemId')}/state`, { body: { state: input.state }, asPerson: true }) }
      }
      throw new Error('type が不正です')
    }
  }
}

export function registerMobileLedger(orca, client) {
  for (const [name, handler] of Object.entries(mobileLedgerHandlers(client))) {
    orca.panels.handle(name, handler)
  }
}
