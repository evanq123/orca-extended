import { join } from 'node:path'
import type { UsageCall } from '#shared/backend/backend-service-contract'

type HostUsageAnalytics = (call: UsageCall) => Promise<unknown>

let headlessTracking: { dir: string; providers: Set<string> } | undefined

// Only a standalone server's operator can opt in on behalf of that server.
export function configureOrcadUsageTracking(dir: string, selection: string | undefined): void {
  headlessTracking = { dir, providers: new Set(selection?.split(',').map((key) => key.trim())) }
}

export function orcadUsageTracking(dir: string, provider: string): boolean | undefined {
  return headlessTracking?.dir === dir ? headlessTracking.providers.has(provider) : undefined
}

let hostUsageAnalytics: HostUsageAnalytics | null = null
let hostUsageDataDir: (() => string) | null = null

/** Each host process has one usage service: the desktop's backend process or orcad's own. */
export function provideHostUsageAnalytics(
  analytics: HostUsageAnalytics,
  dataDir: () => string
): void {
  hostUsageAnalytics = analytics
  hostUsageDataDir = dataDir
}

/** Where this host's usage service keeps a provider's cache file; null before the service is provided. */
export function hostUsageCacheFile(fileName: string): string | null {
  return hostUsageDataDir ? join(hostUsageDataDir(), fileName) : null
}

export function invokeHostUsageAnalytics(call: UsageCall): Promise<unknown> {
  if (!hostUsageAnalytics) {
    return Promise.reject(new Error('Usage analytics are not available on this host.'))
  }
  return hostUsageAnalytics(call)
}
