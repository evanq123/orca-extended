export type UsageHistoryProvider = 'codex' | 'claude'

export type CodexTotals = {
  /** Claude prompt cache creation is part of input. One-hour writes are a subset of all writes. */
  cacheWrite?: number
  cacheWrite1h?: number
  input: number
  cached: number
  output: number
  reasoning: number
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
export type CodexDay = CodexGroup & { day: string; count: number; host: string }
export type CodexWindow = {
  account: string
  window: string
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
  | { kind: 'enable'; id: string; enabled: boolean }
  | { kind: 'link'; id: string; account: string; localAccount: string | null }
  | { kind: 'receive'; target: SyncTarget; pages: unknown[] }
  | { kind: 'revoke'; target: SyncTarget }
export type HistoryState = CodexDashboardData & { targets: SyncTarget[] }
