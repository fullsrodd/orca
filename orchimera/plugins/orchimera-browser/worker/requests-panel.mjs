// The お願い panel: the person's open handoffs (built-in browser and Chrome), each with a way back to its workspace.
export const REQUESTS_READ = 'requests.read'
export const REQUESTS_OPEN = 'requests.open'

const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')

/**
 * The host row an agent's ORCA_WORKTREE_ID names. Agents get the legacy `repoId::path` id while
 * the plugin API lists `identity:wt2:…` ids, so a legacy id matches the row with its path.
 */
export function findWorkspace(rows, worktreeId) {
  if (typeof worktreeId !== 'string' || !worktreeId) return null
  const exact = rows.find((row) => row.id === worktreeId)
  if (exact) return exact
  const sep = worktreeId.indexOf('::')
  if (sep <= 0) return null
  const path = worktreeId.slice(sep + 2)
  const byPath = rows.filter((row) => row.kind !== 'folder' && row.path === path)
  return byPath.length === 1 ? byPath[0] : null
}

/**
 * list(): [{ pageId, reason, worktreeId, since }]; workspaces(): host workspace rows ({ id, name, branch }).
 * Returns the panel's view model; never throws (the panel shows a fixed reason instead).
 */
export async function readRequests({ list, workspaces, now = Date.now }) {
  const rows = list()
  let listed = []
  try {
    listed = await workspaces()
  } catch {
    // Names are a convenience; the requests still show.
  }
  return {
    readAt: new Date(now()).toISOString(),
    items: rows.map((row) => {
      const workspace = findWorkspace(listed, row.worktreeId)
      return {
        pageId: text(row.pageId, 128),
        reason: text(row.reason),
        workspace: workspace ? text(workspace.name || workspace.branch, 80) : row.worktreeId ? '（名前不明のワークスペース）' : null,
        canOpen: Boolean(workspace),
        waitingMinutes: Math.max(0, Math.floor((now() - row.since) / 60_000))
      }
    })
  }
}

/** Opens the workspace of one open request; the panel names it by pageId only, never by workspace id. */
export async function openRequest({ list, workspaces, openWorkspace }, input) {
  const pageId = typeof input?.pageId === 'string' ? input.pageId : ''
  const row = list().find((candidate) => candidate.pageId === pageId)
  const workspace = row?.worktreeId ? findWorkspace(await workspaces(), row.worktreeId) : null
  if (!workspace) {
    return { ok: false, code: 'not_found' }
  }
  await openWorkspace(workspace.id)
  return { ok: true }
}

export function registerRequestsPanel(orca, status, extraAttention = () => []) {
  if (typeof orca.panels?.handle !== 'function') {
    return false
  }
  const deps = {
    list: () => [
      ...status.list(),
      ...extraAttention().map((item) => ({
        pageId: item.id,
        reason: item.reason,
        worktreeId: item.worktreeId ?? null,
        since: item.createdAt
      }))
    ],
    workspaces: async () => (await orca.host.call('workspace.list', {})).workspaces ?? [],
    openWorkspace: (workspaceId) => orca.host.call('workspace.open', { workspaceId })
  }
  orca.panels.handle(REQUESTS_READ, () => readRequests(deps))
  orca.panels.handle(REQUESTS_OPEN, (input) => openRequest(deps, input))
  // Reached from a paired phone through the host's orchimera.request.
  orca.panels.handle('mobile.attention.list', () => {
    const snapshot = attentionSnapshot(status.list())
    const more = extraAttention()
    return { ...snapshot, items: [...snapshot.items, ...more].map((item, order) => ({ ...item, order })) }
  })
  return true
}

/** The phone's request inbox (attention-inbox snapshot shape): each open handoff, built-in or Chrome. */
export function attentionSnapshot(rows, now = Date.now) {
  const items = rows.map((row, order) => ({
    id: `browser:${text(row.pageId, 128)}`,
    kind: String(row.pageId).startsWith('chrome:') ? 'chrome-handoff' : 'browser-handoff',
    reason: text(row.reason),
    createdAt: row.since,
    order,
    target: { kind: 'browser-page', browserPageId: text(row.pageId, 128) },
    ...(row.worktreeId ? { worktreeId: text(row.worktreeId, 8192) } : {})
  }))
  return { revision: items.reduce((latest, item) => Math.max(latest, item.createdAt), 0) || now(), items }
}

