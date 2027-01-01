import { dirname } from 'node:path'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { CLAUDE_QUOTA_HISTORY_FILE, opaqueClaudeAccount } from '../../../codex-history/identity'
import { hostUsageCacheFile } from '../../../usage/host-usage-analytics'

export function claudeQuotaIdentity(slot: UsageReadingAccount | undefined) {
  const saved =
    slot?.runtime === 'host' && slot.accountId
      ? getClaudeProfileRouter()?.savedAccount(slot.accountId)
      : undefined
  const user = saved?.claudeUser
  return saved && user?.id && user.organizationUuid
    ? {
        account: opaqueClaudeAccount(JSON.stringify([user.id, user.organizationUuid])),
        authenticatedAt: saved.lastAuthenticatedAt
      }
    : null
}

export function recordClaudeQuota(
  reading: ProviderRateLimits,
  startedAt: number,
  account: string | null,
  runtime?: 'host' | 'wsl',
  configDir?: string | null
): void {
  if (
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.usageMetadata?.apiKeyBilling ||
    runtime === 'wsl' ||
    (configDir && parseWslUncPath(configDir))
  ) {
    return
  }
  const filePath = hostUsageCacheFile(CLAUDE_QUOTA_HISTORY_FILE)
  if (!filePath) {
    return
  }
  const { provider, status, error, updatedAt, session, weekly, fableWeekly, monthly } = reading
  const source = reading.usageMetadata?.source
  void import('../../../usage/scan-worker/usage-scan-worker-spawn')
    .then(({ usageHistoryViaWorker }) =>
      usageHistoryViaWorker(dirname(filePath), {
        kind: 'record',
        provider: 'claude',
        account,
        reading: {
          provider,
          status,
          error,
          updatedAt,
          session,
          weekly,
          fableWeekly,
          monthly,
          ...(source === 'live-session' && { usageMetadata: { source } })
        },
        startedAt
      })
    )
    .catch(() => console.warn('[claude-history] Failed to save a quota observation'))
}
