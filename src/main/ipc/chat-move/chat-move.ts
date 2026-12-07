// Orchimera host extension: before a Claude or Codex chat moves to another local workspace, put a copy
// of its transcript under a new id recording that workspace, where the agent (and Orca's adoption) resumes it.
import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import { isTrustedUIRenderer } from '../ui'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'

const SESSION_ID = /^[0-9a-f-]{8,64}$/i
// Claude cuts longer bucket names to `<first 200>-<hash>`; those are not reproduced here.
const BUCKET_MAX = 200

export type ChatMovePrepareResult = { ok: true; sessionId: string } | { ok: false; reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024

/** The transcript under a new conversation id and folder, so the moved chat owns it and the source keeps its own. */
function renamedTranscript(text: string, from: string, to: string, cwd: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) {
        return line
      }
      try {
        const row: unknown = JSON.parse(line)
        if (!isRecord(row)) {
          return line
        }
        // Claude resumes in the recorded cwd, so the moved chat records the destination's.
        return row.sessionId === from
          ? JSON.stringify({
              ...row,
              sessionId: to,
              ...(typeof row.cwd === 'string' ? { cwd } : {})
            })
          : line
      } catch {
        return line
      }
    })
    .join('\n')
}

/** A Codex rollout under a new thread id, recording the destination as every turn's cwd. */
export function renamedCodexRollout(text: string, to: string, cwd: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.trim()) {
        return line
      }
      try {
        const row: unknown = JSON.parse(line)
        const payload = isRecord(row) ? row.payload : null
        if (!isRecord(row) || !isRecord(payload)) {
          return line
        }
        if (row.type === 'session_meta') {
          return JSON.stringify({ ...row, payload: { ...payload, id: to, cwd } })
        }
        return row.type === 'turn_context' && typeof payload.cwd === 'string'
          ? JSON.stringify({ ...row, payload: { ...payload, cwd } })
          : line
      } catch {
        return line
      }
    })
    .join('\n')
}

/** Codex finds a thread by the id in its rollout's name, beside the source in the same home. */
async function copyCodexRollout(
  sessionId: string,
  worktreePath: string
): Promise<ChatMovePrepareResult> {
  const found = await resolveSessionFilePath('codex', sessionId).catch(() => null)
  if (!found) {
    return { ok: false, reason: 'not-found' }
  }
  const source = await realpath(found)
  const info = await stat(source)
  if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) {
    return { ok: false, reason: 'too-large' }
  }
  const movedId = randomUUID()
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
  await writeFile(
    join(dirname(source), `rollout-${stamp}-${movedId}.jsonl`),
    renamedCodexRollout(await readFile(source, 'utf8'), movedId, worktreePath),
    { flag: 'wx' }
  )
  return { ok: true, sessionId: movedId }
}

export function registerChatMoveHandlers(store: Store, ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'chatMove:prepareClaudeTranscript',
    async (event, args: unknown): Promise<ChatMovePrepareResult> => {
      if (!isTrustedUIRenderer(event.sender)) {
        return { ok: false, reason: 'untrusted' }
      }
      const record = isRecord(args) ? args : {}
      const sessionId = typeof record.sessionId === 'string' ? record.sessionId : ''
      const parsed =
        typeof record.toWorktreeId === 'string' ? splitWorktreeId(record.toWorktreeId) : null
      if (!SESSION_ID.test(sessionId) || !parsed) {
        return { ok: false, reason: 'invalid' }
      }
      // Only a registered local project's folder may receive a transcript.
      if (!store.getRepos().some((repo) => repo.id === parsed.repoId)) {
        return { ok: false, reason: 'unknown-workspace' }
      }
      if (!(await stat(parsed.worktreePath).catch(() => null))?.isDirectory()) {
        return { ok: false, reason: 'unknown-workspace' }
      }
      if (record.agent === 'codex') {
        return copyCodexRollout(sessionId, parsed.worktreePath)
      }
      const bucket = encodeClaudeProjectPath(parsed.worktreePath)
      if (bucket.length > BUCKET_MAX) {
        return { ok: false, reason: 'path-too-long' }
      }
      // The same homes Claude's own conversation copy searches.
      const router = getClaudeProfileRouter()
      const homes = router
        ? [router.systemDefaultHome(), ...router.accountHomes()]
        : [process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')]
      const projectsDirs = [...new Set(homes.map((home) => join(home, 'projects')))]
      for (const projectsDir of projectsDirs) {
        const source = await resolveSessionFilePath('claude', sessionId, {
          claudeProjectsDir: projectsDir
        }).catch(() => null)
        if (!source) {
          continue
        }
        const info = await stat(source)
        if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) {
          return { ok: false, reason: 'too-large' }
        }
        const movedId = randomUUID()
        const destinationDir = join(projectsDir, bucket)
        await mkdir(destinationDir, { recursive: true })
        await writeFile(
          join(destinationDir, `${movedId}.jsonl`),
          renamedTranscript(
            await readFile(source, 'utf8'),
            sessionId,
            movedId,
            parsed.worktreePath
          ),
          { flag: 'wx' }
        )
        return { ok: true, sessionId: movedId }
      }
      return { ok: false, reason: 'not-found' }
    }
  )
}
