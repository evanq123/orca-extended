import { dirname, join } from 'node:path'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { readCodexAuthIdentity } from '../../../codex-accounts/credentials/codex-auth-identity'
import { opaqueAccount, CODEX_QUOTA_HISTORY_FILE } from '../../../codex-history/identity'
import { usageHistoryViaWorker } from '../../../usage/scan-worker/usage-scan-worker-spawn'
import { hostUsageCacheFile } from '../../../usage/host-usage-analytics'
import { getCodexHomePath, readCodexBackendFile } from './codex-backend-auth'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

const QUOTA_IDENTITY_READ_MS = 500

async function readAccount(homePath: string, outerSignal?: AbortSignal): Promise<string | null> {
  const timeout = AbortSignal.timeout(QUOTA_IDENTITY_READ_MS)
  const signal = outerSignal ? AbortSignal.any([outerSignal, timeout]) : timeout
  try {
    const auth = await readCodexBackendFile(join(homePath, 'auth.json'), signal)
    const identity = readCodexAuthIdentity(auth)
    return identity?.chatgptUserId && identity.workspaceAccountId
      ? opaqueAccount(JSON.stringify([identity.chatgptUserId, identity.workspaceAccountId]))
      : null
  } catch {
    return null
  }
}

/** Sample the credential's identity on both sides of the provider read to fence login switches. */
export function beginCodexQuotaObservation(
  options?: CodexRateLimitFetchOptions
): ((reading: ProviderRateLimits) => Promise<void>) | undefined {
  const filePath = hostUsageCacheFile(CODEX_QUOTA_HISTORY_FILE)
  const signal = options?.signal
  if (!filePath || signal?.aborted || options?.readingAccount?.runtime === 'wsl') {
    return undefined
  }
  const homePath = getCodexHomePath(options?.codexHomePath)
  if (parseWslUncPath(homePath)) {
    return undefined
  }
  const dataDir = dirname(filePath)
  const startedAt = Date.now()
  const initialAccount = readAccount(homePath, signal)
  return async (reading) => {
    if (
      signal?.aborted ||
      reading.status !== 'ok' ||
      reading.error !== null ||
      reading.usageMetadata?.apiKeyBilling ||
      reading.updatedAt < startedAt
    ) {
      return
    }
    const [before, after] = await Promise.all([initialAccount, readAccount(homePath, signal)])
    if (signal?.aborted || (before !== null && after !== null && before !== after)) {
      return
    }
    try {
      const { provider, status, error, updatedAt, session, weekly, monthly } = reading
      await usageHistoryViaWorker(dataDir, {
        kind: 'record',
        provider: 'codex',
        account: before === after ? before : null,
        reading: { provider, status, error, updatedAt, session, weekly, monthly },
        startedAt
      })
    } catch {
      console.warn('[codex-history] Failed to save a quota observation')
    }
  }
}
