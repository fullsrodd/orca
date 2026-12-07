// The 「Chrome」 panel: beside the conversation, the Chrome tabs its workspace drives, as a live picture the
// person can click through. Tabs belong to a workspace through page-worktrees.json, so the pairing
// survives Orca and worker restarts. The panel never sees a workspace id; it names a tab by pageId only.
import { findWorkspace } from './requests-panel.mjs'

export const CHROME_VIEW_LIST = 'chromeView.list'
export const CHROME_VIEW_FRAME = 'chromeView.frame'
export const CHROME_VIEW_CLICK = 'chromeView.click'

const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '')

/** The tabs of the workspace now in front: [{ pageId, title, url }]. */
export async function tabsOfActiveWorkspace({ readContext, workspaces, pages }) {
  const context = await readContext()
  const active = context?.workspaceId
  if (!active) return []
  const rows = await workspaces()
  return pages()
    .filter((page) => page.worktreeId && findWorkspace(rows, page.worktreeId)?.id === active)
    .map((page) => ({ pageId: page.browserPageId, title: text(page.title), url: text(page.url, 500) }))
}

export function registerChromeViewPanel(orca, { commands, service }) {
  const deps = {
    readContext: () => orca.host.call('workspace.readContext', {}),
    workspaces: async () => (await orca.host.call('workspace.list', {})).workspaces ?? [],
    pages: () => commands.pages()
  }
  // Only a tab of the workspace in front may be shown or clicked from the panel.
  const ownTab = async (input) => {
    const pageId = typeof input?.pageId === 'string' ? input.pageId : ''
    const tabs = await tabsOfActiveWorkspace(deps)
    if (!tabs.some((tab) => tab.pageId === pageId)) throw new Error('このワークスペースのタブではありません')
    return pageId
  }
  orca.panels.handle(CHROME_VIEW_LIST, async () => ({
    connected: service.isConnected(),
    tabs: await tabsOfActiveWorkspace(deps)
  }))
  orca.panels.handle(CHROME_VIEW_FRAME, async (input) => {
    const pageId = await ownTab(input)
    const cdp = (method, params = {}) => service.cdp(pageId, method, params)
    // A background tab paints only while it emulates focus (commands.inView keeps that brief).
    await commands.inView(pageId, cdp)
    const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 60 })
    if (typeof shot?.data !== 'string') throw new Error('Chromeから画面を受け取れませんでした')
    return { data: shot.data }
  })
  orca.panels.handle(CHROME_VIEW_CLICK, async (input) => {
    const pageId = await ownTab(input)
    const fx = Number(input?.x)
    const fy = Number(input?.y)
    if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) throw new Error('位置が不正です')
    const cdp = (method, params = {}) => service.cdp(pageId, method, params)
    const metrics = await cdp('Page.getLayoutMetrics')
    const viewport = metrics?.cssVisualViewport ?? metrics?.layoutViewport
    const x = Math.round(fx * (viewport?.clientWidth ?? 0))
    const y = Math.round(fy * (viewport?.clientHeight ?? 0))
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
    return { ok: true }
  })
}
