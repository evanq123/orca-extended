import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isAcpHistory,
  type CodexDashboardData as DashboardData,
  type UsageHistoryProvider,
  type HistoryCommand,
  type HistoryCursor,
  type HistoryHost,
  type SyncTarget
} from '#shared/agent-usage/analytics/codex-history'
import {
  ACP_SAVED_USAGE_CAPABILITY,
  ANTIGRAVITY_HISTORY_CAPABILITY,
  CLAUDE_HISTORY_CAPABILITY,
  CODEX_HISTORY_CAPABILITY,
  GROK_HISTORY_CAPABILITY
} from '#shared/remote-runtime/protocol/host-runtime-capabilities'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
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

const capabilities = {
  antigravity: ANTIGRAVITY_HISTORY_CAPABILITY,
  claude: CLAUDE_HISTORY_CAPABILITY,
  codex: CODEX_HISTORY_CAPABILITY,
  grok: GROK_HISTORY_CAPABILITY
} as const satisfies Record<UsageHistoryProvider, string>

function invoke(provider: UsageHistoryProvider, request: HistoryCommand) {
  const api = window.api.rateLimits[`${provider}History`]
  if (!api) {
    throw new Error('Desktop access required')
  }
  return api(request)
}

async function syncHost(
  provider: UsageHistoryProvider,
  target: SyncTarget,
  signal: AbortSignal
): Promise<HistoryHost['status']> {
  try {
    const proof = await runtimeEnvironmentCapabilityProof(target.id, capabilities[provider], 8000, {
      wake: false
    })
    if (!proof.supported) {
      return 'unsupported'
    }
    const archive = isAcpHistory(provider)
      ? await runtimeEnvironmentCapabilityProof(target.id, ACP_SAVED_USAGE_CAPABILITY, 8000, {
          wake: false
        })
      : null
    if (
      archive &&
      (archive.runtimeId !== proof.runtimeId || archive.pairingRevision !== proof.pairingRevision)
    ) {
      return 'offline'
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
        {
          method: `${provider}Usage:historyV1`,
          params: archive?.supported ? { includeSaved: true, cursor } : cursor
        },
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
        await invoke(provider, { kind: 'revoke', target })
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
    await invoke(provider, { kind: 'receive', target, pages })
    return 'live'
  } catch (error) {
    if (
      isPairingRefusedError(error) ||
      isRuntimeScopeForbiddenError(error) ||
      (error instanceof RuntimeRpcCallError && error.code === 'unauthorized')
    ) {
      await invoke(provider, { kind: 'revoke', target })
      return 'disabled'
    }
    return error instanceof RuntimeRpcCallError ? 'error' : 'offline'
  }
}

async function refreshHistory(
  provider: UsageHistoryProvider,
  scope: string,
  op: HistoryCommand | undefined,
  force: boolean,
  signal: AbortSignal,
  publish: (data: DashboardData) => void
): Promise<void> {
  if (op) {
    await invoke(provider, op)
  }
  const initial = await invoke(provider, { kind: 'read', scope })
  if (signal.aborted || !initial) {
    return
  }
  publish(initial)
  if (op?.kind === 'clear') {
    return
  }
  const states = new Map<string, HistoryHost['status']>()
  // Grok and Antigravity receive observations from existing activity.
  const usage =
    provider === 'claude'
      ? window.api.claudeUsage
      : provider === 'codex'
        ? window.api.codexUsage
        : undefined
  const local = usage?.refresh({ force }).then(
    (scan) => {
      if (scan.lastScanError) {
        states.set('local', 'error')
      }
    },
    () => states.set('local', 'error')
  )
  const queue = initial.targets.slice()
  if (!local && queue.length === 0) {
    return
  }
  async function syncNext() {
    while (queue.length && !signal.aborted) {
      const target = queue.shift()!
      states.set(target.id, await syncHost(provider, target, signal))
    }
  }
  await Promise.all([local, syncNext(), syncNext()])
  signal.throwIfAborted()
  const updated = await invoke(provider, { kind: 'read', scope })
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
  publish({
    ...updated,
    hosts,
    partial:
      updated.partial ||
      hosts.some((host) => (scope === 'all' || scope === host.id) && host.status === 'error')
  })
}

export function useUsageDashboard(provider: UsageHistoryProvider) {
  const [scope, setScope] = useState('local')
  const [snapshot, setSnapshot] = useState<{
    provider: UsageHistoryProvider
    scope: string
    data: DashboardData
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const active = useRef<AbortController | null>(null)
  const tracked = useAppStoreKeyWhen(
    !isAcpHistory(provider),
    provider === 'claude' ? 'claudeUsageScanState' : 'codexUsageScanState',
    (state) => state?.enabled,
    undefined
  )
  const load = useCallback(
    async (op?: HistoryCommand, force = false) => {
      active.current?.abort()
      const request = new AbortController()
      active.current = request
      const { signal } = request
      setLoading(true)
      setFailed(false)
      try {
        await refreshHistory(provider, scope, op, force, signal, (data) => {
          // A host can be retired or revoke access while its summaries are open.
          if (
            scope !== 'local' &&
            scope !== 'all' &&
            !data.hosts.some((host) => host.id === scope && host.enabled)
          ) {
            setScope('local')
          }
          setSnapshot({ provider, scope, data })
        })
      } catch {
        if (!signal.aborted) {
          setFailed(true)
        }
      }
      if (!signal.aborted) {
        setLoading(false)
        active.current = null
      }
    },
    [provider, scope]
  )
  const data = snapshot?.provider === provider && snapshot.scope === scope ? snapshot.data : null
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
    const stopRefresh = installWindowVisibilityInterval({
      run: refresh,
      intervalMs: 5 * 60_000,
      slowWhileUnfocused: true
    })
    return () => {
      active.current?.abort()
      off()
      changed()
      stopRefresh()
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
    failed,
    provider,
    scope,
    setScope,
    setTracking: (enabled: boolean): void => void load({ kind: 'tracking', enabled }),
    refresh: (): void => void load(undefined, true),
    setEnabled: (id: string, enabled: boolean): void => void load({ kind: 'enable', id, enabled }),
    clear: (): void => void load({ kind: 'clear' }),
    link: (id: string, account: string, localAccount: string | null): void =>
      void load({ kind: 'link', id, account, localAccount })
  }
}
