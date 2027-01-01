import { dirname } from 'node:path'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isUnattributedAntigravityReading } from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import {
  ANTIGRAVITY_QUOTA_HISTORY_FILE,
  GROK_QUOTA_HISTORY_FILE,
  antigravityWindowId,
  opaqueAntigravityAccount,
  opaqueGrokAccount
} from '../../codex-history/identity'
import { hostUsageCacheFile } from '../../usage/host-usage-analytics'

function numericWindow({ usedPercent, windowMinutes, resetsAt }: RateLimitWindow): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

// Send only the numeric windows and opaque identifiers, never provenance strings or provider labels.
export function recordProviderQuota(
  limits: ProviderRateLimits,
  startedAt: number,
  context:
    | { provider: 'antigravity'; accountId: string | null }
    | { provider: 'grok'; teamId: string | null; knownPeriod: boolean }
): void {
  const { provider, status, error, updatedAt, usageMetadata } = limits
  const source = usageMetadata?.source
  if (
    provider !== context.provider ||
    status !== 'ok' ||
    error !== null ||
    updatedAt < startedAt ||
    usageMetadata?.apiKeyBilling ||
    usageMetadata?.chatBilledMethod ||
    usageMetadata?.unsupportedUsage ||
    isUnattributedAntigravityReading(limits) ||
    (source !== 'cli' && !(provider === 'grok' && source === 'oauth'))
  ) {
    return
  }
  const path = hostUsageCacheFile(
    provider === 'antigravity' ? ANTIGRAVITY_QUOTA_HISTORY_FILE : GROK_QUOTA_HISTORY_FILE
  )
  if (!path) {
    return
  }
  const reading: ProviderRateLimits = {
    provider,
    status,
    error,
    updatedAt,
    session: null,
    weekly: null,
    usageMetadata: { source }
  }
  let account: string | null = null
  if (context.provider === 'antigravity') {
    if (context.accountId) {
      account = opaqueAntigravityAccount(context.accountId)
    }
    reading.buckets = []
    for (const bucket of limits.buckets ?? []) {
      if (bucket.id) {
        const id = antigravityWindowId(bucket.id, bucket.windowMinutes, bucket.group)
        reading.buckets.push({ ...numericWindow(bucket), id, name: id })
      }
    }
  } else {
    const login = usageMetadata?.loginIdentity
    if (login) {
      account = opaqueGrokAccount(JSON.stringify([login, context.teamId]))
    }
    reading.weekly = limits.weekly && numericWindow(limits.weekly)
    if (reading.weekly && !context.knownPeriod) {
      reading.weekly.windowMinutes = 0
    }
    reading.monthly = limits.monthly && numericWindow(limits.monthly)
  }
  void import('../../usage/scan-worker/usage-scan-worker-spawn')
    .then(({ usageHistoryViaWorker }) =>
      usageHistoryViaWorker(dirname(path), {
        kind: 'record',
        provider,
        account,
        reading,
        startedAt
      })
    )
    .catch(() => console.warn('[usage-history] Failed to save a quota observation'))
}
