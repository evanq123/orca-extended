import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CodexDashboardData,
  HistoryCommand,
  HistoryCursor,
  HistoryHost,
  SyncTarget
} from '#shared/agent-usage/analytics/codex-history'
import { CODEX_HISTORY_CAPABILITY } from '#shared/remote-runtime/protocol/host-runtime-capabilities'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { runtimeEnvironmentCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  isPairingRefusedError,
  isRuntimeScopeForbiddenError,
  RuntimeRpcCallError
} from '@/runtime/rpc/calls/runtime-rpc-result'

function invoke(request: HistoryCommand) {
  const api = window.api.rateLimits.codexHistory
  if (!api) {
    throw new Error('Desktop access required')
  }
  return api(request)
}

async function syncHost(target: SyncTarget, signal: AbortSignal): Promise<HistoryHost['status']> {
  try {
    const proof = await runtimeEnvironmentCapabilityProof(
      target.id,
      CODEX_HISTORY_CAPABILITY,
      8000,
      { wake: false }
    )
    if (!proof.supported) {
      return 'unsupported'
    }
    let cursor = target.cursor
    const pages: unknown[] = []
    for (;;) {
      signal.throwIfAborted()
      const page = await callRuntimeRpc<{
        version: number
        disabled?: boolean
        more?: boolean
        cursor: HistoryCursor
      }>(
        { kind: 'environment', environmentId: target.id },
        'usage.call',
        { method: 'codexUsage:historyV1', params: cursor },
        {
          signal,
          timeoutMs: 15_000,
          responseTimeoutMs: 120_000,
          background: true,
          expectedEnvironmentPairingRevision: proof.pairingRevision,
          expectedEnvironmentRuntimeId: proof.runtimeId
        }
      )
      signal.throwIfAborted()
      if (page.version !== 1) {
        return 'unsupported'
      }
      if (page.disabled) {
        await invoke({ kind: 'revoke', target })
        return 'disabled'
      }
      pages.push(page)
      if (!page.more) {
        break
      }
      if (
        !Number.isSafeInteger(page.cursor.after) ||
        page.cursor.after <= 0 ||
        (cursor?.generation === page.cursor.generation && page.cursor.after <= cursor.after) ||
        pages.length >= 1000
      ) {
        return 'error'
      }
      cursor = page.cursor
    }
    await invoke({ kind: 'receive', target, pages })
    return 'live'
  } catch (error) {
    if (
      isPairingRefusedError(error) ||
      isRuntimeScopeForbiddenError(error) ||
      (error instanceof RuntimeRpcCallError && error.code === 'unauthorized')
    ) {
      await invoke({ kind: 'revoke', target })
      return 'disabled'
    }
    return error instanceof RuntimeRpcCallError ? 'error' : 'offline'
  }
}

export function useCodexDashboard(scope: string) {
  const [snapshot, setSnapshot] = useState<{ scope: string; data: CodexDashboardData } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  const tracked = useAppStoreKey('codexUsageScanState', (state) => state?.enabled)
  const load = useCallback(
    async (op?: HistoryCommand, force = false) => {
      active.current?.abort()
      const request = new AbortController()
      active.current = request
      const { signal } = request
      setLoading(true)
      setError(null)
      try {
        if (op) {
          await invoke(op)
        }
        const initial = await invoke({ kind: 'read', scope })
        if (signal.aborted || !initial) {
          return
        }
        setSnapshot({ scope, data: initial })
        if (op?.kind === 'clear') {
          return
        }
        const states = new Map<string, HistoryHost['status']>()
        const local = window.api.codexUsage.refresh({ force }).then(
          (scan) => {
            if (scan.lastScanError) {
              states.set('local', 'error')
            }
          },
          () => states.set('local', 'error')
        )
        const queue = initial.targets.slice()
        async function syncNext() {
          while (queue.length && !signal.aborted) {
            const target = queue.shift()!
            states.set(target.id, await syncHost(target, signal))
          }
        }
        await Promise.all([local, syncNext(), syncNext()])
        signal.throwIfAborted()
        const updated = await invoke({ kind: 'read', scope })
        if (!updated || signal.aborted) {
          return
        }
        const hosts = updated.hosts.map((host) => {
          const status = states.get(host.id)
          if (!status || !host.enabled || (status === 'offline' && host.syncedAt !== null)) {
            return host
          }
          return { ...host, status }
        })
        setSnapshot({
          scope,
          data: {
            ...updated,
            hosts,
            partial:
              updated.partial ||
              hosts.some(
                (host) => (scope === 'all' || scope === host.id) && host.status === 'error'
              )
          }
        })
      } catch {
        if (!signal.aborted) {
          setError('Could not refresh Codex usage history.')
        }
      } finally {
        if (!signal.aborted) {
          setLoading(false)
          active.current = null
        }
      }
    },
    [scope]
  )
  const data = snapshot?.scope === scope ? snapshot.data : null
  const watched = JSON.stringify(
    data?.hosts.filter((host) => host.id !== 'local' && host.enabled).map((host) => host.id) ?? []
  )
  useEffect(() => {
    void load()
    const refresh = () => {
      if (!active.current && !document.hidden) {
        void load()
      }
    }
    const retire = () => {
      setSnapshot(null)
      void load()
    }
    const off = onRuntimeEnvironmentsRetired(retire)
    const changed = onRuntimeEnvironmentRevisionsChanged(retire)
    const timer = setInterval(refresh, 5 * 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active.current?.abort()
      off()
      changed()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load, tracked])
  useEffect(() => {
    const ids: string[] = JSON.parse(watched)
    const stops = ids.map((id) =>
      subscribeRuntimeHostContactRegained(id, () => {
        if (!active.current) {
          void load()
        }
      })
    )
    return () => stops.forEach((stop) => stop())
  }, [watched, load])
  return {
    data,
    loading,
    error,
    refresh: (): void => void load(undefined, true),
    setEnabled: (id: string, enabled: boolean): void => void load({ kind: 'enable', id, enabled }),
    clear: (): void => void load({ kind: 'clear' }),
    link: (id: string, account: string, localAccount: string | null): void =>
      void load({ kind: 'link', id, account, localAccount })
  }
}
