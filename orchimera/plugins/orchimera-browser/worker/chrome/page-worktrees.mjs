// Which conversation's workspace drives each Chrome tab, kept across Orca / worker restarts so a
// handoff alert and the tab list still find the tab's conversation (ported from Orchimera's
// chrome-relay-page-worktrees). Chrome keeps the tab (and its id) open while the worker restarts;
// a closed tab drops its entry. The file sits next to the built-in browser's stop state:
// `<userData>/plugins-data/<pluginKey>/page-worktrees.json` (see built-in-control.mjs). With no
// file path the links live in memory only. Worktree ids name conversations: never logged here.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { cliUserDataPath, pluginKey } from '../built-in-control.mjs'
import { parsePageId } from './protocol.mjs'

export const PAGE_WORKTREES_FILE = 'page-worktrees.json'
export const MAX_PAGES = 200
export const MAX_WORKTREE_ID = 8192

/** The file of the profile `env` names (same rule as builtInControlPath), or null when it cannot be named. */
export function pageWorktreesPath(env = process.env, options = {}) {
  try {
    const userData = cliUserDataPath(env, options)
    const key = options.key !== undefined ? options.key : pluginKey()
    return userData && key ? join(userData, 'plugins-data', key, PAGE_WORKTREES_FILE) : null
  } catch {
    return null
  }
}

export class PageWorktrees {
  /** filePath: where the links are kept, or null for memory only. `fs` lets a test watch the writes. */
  constructor(filePath = null, fs = { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync }) {
    this.filePath = filePath || null
    this.fs = fs
    this.worktrees = new Map()
    if (!this.filePath) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      const pages = parsed && typeof parsed === 'object' ? parsed.pages : {}
      for (const [pageId, worktreeId] of Object.entries(pages && typeof pages === 'object' ? pages : {})) {
        if (parsePageId(pageId) && typeof worktreeId === 'string' && worktreeId.length > 0 && worktreeId.length <= MAX_WORKTREE_ID) {
          this.worktrees.set(pageId, worktreeId)
        }
      }
      while (this.worktrees.size > MAX_PAGES) this.worktrees.delete(this.worktrees.keys().next().value)
    } catch {
      // No file yet, or a damaged one: tabs link again on the agent's next command.
    }
  }

  get size() {
    return this.worktrees.size
  }

  get(browserPageId) {
    return this.worktrees.get(browserPageId)
  }

  set(browserPageId, worktreeId) {
    if (this.worktrees.get(browserPageId) === worktreeId) return
    this.worktrees.delete(browserPageId)
    this.worktrees.set(browserPageId, worktreeId)
    while (this.worktrees.size > MAX_PAGES) this.worktrees.delete(this.worktrees.keys().next().value)
    this.save()
  }

  delete(browserPageId) {
    if (this.worktrees.delete(browserPageId)) this.save()
  }

  /** A profile reported all its tabs: the ones it no longer has are closed (or Chrome restarted). */
  retainProfile(profileKey, browserPageIds) {
    let changed = false
    for (const pageId of [...this.worktrees.keys()]) {
      if (parsePageId(pageId)?.profileKey === profileKey && !browserPageIds.has(pageId)) {
        this.worktrees.delete(pageId)
        changed = true
      }
    }
    if (changed) this.save()
  }

  /** Whole-file replace (write then rename), so a reader never sees half a file. */
  save() {
    if (!this.filePath) return
    const temporary = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      this.fs.mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
      this.fs.writeFileSync(temporary, JSON.stringify({ pages: Object.fromEntries(this.worktrees) }, null, 2), { mode: 0o600 })
      this.fs.renameSync(temporary, this.filePath)
    } catch {
      // The link still holds in memory for this run.
      try {
        this.fs.rmSync(temporary, { force: true })
      } catch {}
    }
  }
}
