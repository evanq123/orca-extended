import type { AcpHistoryProvider, CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import { usageHistoryViaWorker } from './usage-scan-worker-spawn'

/** Token accounting must never delay a prompt or affect its result. */
export function recordAcpHistory(
  provider: AcpHistoryProvider,
  event: CodexEvent,
  dataDirectory: string
): void {
  void usageHistoryViaWorker(dataDirectory, { kind: 'prompt', provider, event }).catch(() =>
    console.warn('[usage] Could not record prompt usage.')
  )
}
