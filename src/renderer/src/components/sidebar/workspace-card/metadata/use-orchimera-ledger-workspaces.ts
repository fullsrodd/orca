import { useEffect, useState } from 'react'

export type OrchimeraLedgerWorkspace = {
  nativeId: string
  itemId: string
  title: string
  state: string
  openAsks: number
}

const REFRESH_MS = 60_000
let cache = new Map<string, OrchimeraLedgerWorkspace[]>()
let loadedAt = 0
let inflight: Promise<void> | null = null
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

function isWorkspace(value: unknown): value is OrchimeraLedgerWorkspace {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'nativeId' in value &&
    typeof value.nativeId === 'string' &&
    'itemId' in value &&
    typeof value.itemId === 'string' &&
    'title' in value &&
    typeof value.title === 'string' &&
    'state' in value &&
    typeof value.state === 'string' &&
    'openAsks' in value &&
    typeof value.openAsks === 'number'
  )
}

async function refresh(): Promise<void> {
  if (inflight) {
    return inflight
  }
  inflight = (async () => {
    try {
      const response = await window.api.orchimera?.pluginRequest({
        plugin: 'orchimera-taskgod',
        name: 'ledger.workspaces'
      })
      if (
        !response ||
        typeof response !== 'object' ||
        !('workspaces' in response) ||
        !Array.isArray(response.workspaces)
      ) {
        return
      }
      const next = new Map<string, OrchimeraLedgerWorkspace[]>()
      for (const row of response.workspaces) {
        if (!isWorkspace(row)) {
          continue
        }
        next.set(row.nativeId, [...(next.get(row.nativeId) ?? []), row])
      }
      cache = next
      for (const listener of listeners) {
        listener()
      }
    } catch {
      // The badge is optional while TaskGod is unconfigured or its plugin is still starting.
    } finally {
      loadedAt = Date.now()
      inflight = null
    }
  })()
  return inflight
}

export function useOrchimeraLedgerWorkspace(
  instanceId: string | undefined
): OrchimeraLedgerWorkspace[] {
  const [, render] = useState(0)
  useEffect(() => {
    const listener = (): void => render((revision) => revision + 1)
    listeners.add(listener)
    if (Date.now() - loadedAt > REFRESH_MS) {
      void refresh()
    }
    timer ??= setInterval(() => void refresh(), REFRESH_MS)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && timer) {
        clearInterval(timer)
        timer = null
      }
    }
  }, [])
  return instanceId ? (cache.get(`workspace:${instanceId}`) ?? []) : []
}

export const refreshOrchimeraLedgerWorkspaces = refresh
