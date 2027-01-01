export const historyProviders = ['codex', 'claude', 'grok', 'antigravity'] as const
export type UsageHistoryProvider = (typeof historyProviders)[number]
export type AcpHistoryProvider = 'grok' | 'antigravity'

export function isAcpHistory(provider: UsageHistoryProvider): provider is AcpHistoryProvider {
  return provider === 'grok' || provider === 'antigravity'
}

export type CodexTotals = {
  /** Claude prompt cache creation is part of input. One-hour writes are a subset of all writes. */
  cacheWrite?: number | null
  cacheWrite1h?: number
  input: number
  cached: number | null
  output: number
  reasoning: number | null
  costUsd: number | null
}
export type CodexGroup = CodexTotals & {
  model: string | null
  effort: string | null
  tier: 'fast' | 'standard' | null
  agent: 'parent' | 'subagent' | null
  account: string | null
  project: string | null
  session: string | null
  root: string | null
}
export type CodexEvent = CodexGroup & { at: number; key: string }
export type CodexDay = CodexGroup & { day: string; count: number; host: string; saved?: 0 | 1 }
export type CodexWindow = {
  account: string
  window: string
  source?: 'cli' | 'oauth' | 'legacy'
  minutes: number | null
  resetAt: number | null
  firstAt: number
  lastAt: number
  used: number
  samples: number
  incomplete: boolean
  pointsPerHour: number | null
  exhaustAt: number | null
}
export type HistoryHost = {
  id: string
  name: string
  enabled: boolean
  status: 'live' | 'cached' | 'offline' | 'unsupported' | 'disabled' | 'error'
  syncedAt: number | null
  accounts: string[]
}
export type CodexDashboardData = {
  trackingEnabled?: boolean
  backfillIncomplete?: boolean
  partial: boolean
  hosts: HistoryHost[]
  days: CodexDay[]
  windows: (CodexWindow & { host: string })[]
  links: Record<string, string>
}

export type HistoryCursor = { generation: string; after: number }
export type SyncTarget = { id: string; consent: string; cursor: HistoryCursor | null }
export type HistoryCommand =
  | { kind: 'read'; scope: string }
  | { kind: 'clear' }
  | { kind: 'tracking'; enabled: boolean }
  | { kind: 'enable'; id: string; enabled: boolean }
  | { kind: 'link'; id: string; account: string; localAccount: string | null }
  | { kind: 'receive'; target: SyncTarget; pages: unknown[] }
  | { kind: 'revoke'; target: SyncTarget }
export type HistoryState = CodexDashboardData & { targets: SyncTarget[] }
