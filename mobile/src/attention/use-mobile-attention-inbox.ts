import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  readAttentionInbox,
  type MobileAttentionSnapshot
} from './mobile-attention-inbox-operations'

type HostClientEntry = { hostId: string; client: RpcClient; state: ConnectionState }

const POLL_MS = 15_000

/** Reads the computer's requests now and every POLL_MS while watched; a refusal reads as "no inbox". */
export function watchHostAttention(
  client: RpcClient,
  onSnapshot: (snapshot: MobileAttentionSnapshot | null) => void,
  registerRefetch: (refetch: () => void) => void
): () => void {
  let stopped = false
  const fetchSnapshot = (): void => {
    void readAttentionInbox(client).then((snapshot) => {
      if (!stopped) {
        onSnapshot(snapshot)
      }
    })
  }
  registerRefetch(fetchSnapshot)
  fetchSnapshot()
  const timer = setInterval(fetchSnapshot, POLL_MS)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

/** Per-host inbox snapshots for Home; a host absent from the result shows nothing. */
export function useMobileAttentionInbox(
  clients: readonly HostClientEntry[]
): { hostId: string; snapshot: MobileAttentionSnapshot }[] {
  const [snapshots, setSnapshots] = useState<Record<string, MobileAttentionSnapshot>>({})
  const watchers = useRef(
    new Map<string, { client: RpcClient; stop: () => void; refetch?: () => void }>()
  )

  useEffect(() => {
    const live = new Map(
      clients.filter((entry) => entry.state === 'connected').map((entry) => [entry.hostId, entry])
    )
    for (const [hostId, watcher] of watchers.current) {
      if (live.get(hostId)?.client !== watcher.client) {
        watcher.stop()
        watchers.current.delete(hostId)
        setSnapshots(({ [hostId]: _gone, ...rest }) => rest)
      }
    }
    for (const [hostId, entry] of live) {
      if (watchers.current.has(hostId)) {
        continue
      }
      const record: { client: RpcClient; stop: () => void; refetch?: () => void } = {
        client: entry.client,
        stop: () => {}
      }
      watchers.current.set(hostId, record)
      record.stop = watchHostAttention(
        entry.client,
        (snapshot) =>
          setSnapshots((previous) => {
            if (!snapshot) {
              const { [hostId]: _gone, ...rest } = previous
              return rest
            }
            return { ...previous, [hostId]: snapshot }
          }),
        (refetch) => {
          record.refetch = refetch
        }
      )
    }
  }, [clients])

  useEffect(
    () => () => {
      for (const watcher of watchers.current.values()) {
        watcher.stop()
      }
      watchers.current.clear()
    },
    []
  )

  useFocusEffect(
    useCallback(() => {
      for (const watcher of watchers.current.values()) {
        watcher.refetch?.()
      }
    }, [])
  )

  return clients.flatMap((entry) => {
    const snapshot = snapshots[entry.hostId]
    return snapshot ? [{ hostId: entry.hostId, snapshot }] : []
  })
}
