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

export function registerRequestsPanel(orca, status) {
  if (typeof orca.panels?.handle !== 'function') {
    return false
  }
  const deps = {
    list: () => status.list(),
    workspaces: async () => (await orca.host.call('workspace.list', {})).workspaces ?? [],
    openWorkspace: (workspaceId) => orca.host.call('workspace.open', { workspaceId })
  }
  orca.panels.handle(REQUESTS_READ, () => readRequests(deps))
  orca.panels.handle(REQUESTS_OPEN, (input) => openRequest(deps, input))
  return true
}
