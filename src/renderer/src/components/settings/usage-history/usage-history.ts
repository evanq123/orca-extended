import {
  isAcpHistory,
  type CodexDay as UsageDay,
  type CodexDashboardData as DashboardData,
  type UsageHistoryProvider
} from '#shared/agent-usage/analytics/codex-history'

export type { UsageDay, DashboardData, UsageHistoryProvider }
export const providerNames = {
  codex: 'Codex',
  claude: 'Claude Code',
  grok: 'Grok',
  antigravity: 'Antigravity'
} as const satisfies Record<UsageHistoryProvider, string>

export { isAcpHistory }
export type Quota = DashboardData['windows'][number]
export const DAY_MS = 86_400_000
export const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10)
export type Period = { start: string; end: string }
export const dimensions = [
  'model',
  'effort',
  'tier',
  'agent',
  'root',
  'session',
  'project',
  'account',
  'host',
  'source',
  'day'
] as const
export type Dimension = (typeof dimensions)[number]
const providerCounters = {
  codex: ['total', 'input', 'cached', 'output', 'reasoning', 'count'],
  claude: ['total', 'input', 'cached', 'cacheWrite', 'cacheWrite1h', 'output', 'count'],
  grok: ['total', 'input', 'cached', 'cacheWrite', 'output', 'reasoning', 'count'],
  antigravity: ['total', 'input', 'cached', 'cacheWrite', 'output', 'reasoning', 'count']
} as const
export type Metric = (typeof providerCounters)[UsageHistoryProvider][number] | 'costUsd'
export type Filters = Partial<Record<Dimension, string | null>>

export function providerMetrics(provider: UsageHistoryProvider): readonly Metric[] {
  return isAcpHistory(provider)
    ? providerCounters[provider]
    : [...providerCounters[provider], 'costUsd']
}

export function dimensionValue(row: UsageDay, dimension: Dimension): string | null {
  if (dimension === 'source') {
    return row.saved ? 'saved' : 'live'
  }
  if (dimension === 'account' && row.account === 'unknown') {
    return null
  }
  if (dimension === 'root' && row.agent === 'parent') {
    return row.root ?? row.session
  }
  return row[dimension]
}

type Counts = Pick<UsageDay, 'input' | 'cached' | 'output' | 'reasoning' | 'count' | 'costUsd'> & {
  cacheWrite?: number | null
  cacheWrite1h?: number | null
}

export function summarize(rows: Counts[]) {
  const totals: Required<Counts> & { total: number; partial: boolean } = {
    input: 0,
    output: 0,
    cached: null,
    cacheWrite: null,
    cacheWrite1h: 0,
    reasoning: null,
    total: 0,
    count: 0,
    costUsd: null,
    partial: false
  }
  for (const row of rows) {
    totals.input += row.input
    totals.output += row.output
    for (const key of ['cached', 'reasoning', 'cacheWrite'] as const) {
      const value = row[key]
      if (value != null) {
        totals[key] = (totals[key] ?? 0) + value
      }
    }
    totals.cacheWrite1h =
      row.cacheWrite1h == null || totals.cacheWrite1h === null
        ? null
        : totals.cacheWrite1h + row.cacheWrite1h
    totals.total += row.input + row.output
    totals.count += row.count
    if (row.costUsd === null) {
      totals.partial = true
    } else {
      totals.costUsd = (totals.costUsd ?? 0) + row.costUsd
    }
  }
  return totals
}

export function groupUsage(rows: UsageDay[], dimension: Dimension) {
  const groups = new Map<string | null, UsageDay[]>()
  for (const row of rows) {
    const value = dimensionValue(row, dimension)
    const group = groups.get(value)
    if (group) {
      group.push(row)
    } else {
      groups.set(value, [row])
    }
  }
  return Array.from(groups, ([value, days]) => ({ value, ...summarize(days) }))
}

export function chartUsage(rows: UsageDay[], { start, end }: Period) {
  const first = Date.parse(start)
  const last = Date.parse(end)
  const length = (last - first) / DAY_MS + 1
  const interval = length <= 31 ? 'day' : length <= 126 ? 'week' : 'month'
  const byDay = new Map(groupUsage(rows, 'day').map((point) => [point.value, point]))
  const points = []
  for (let at = first; at <= last;) {
    const day = utcDay(at)
    const date = new Date(at)
    const next =
      interval === 'month'
        ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
        : at + (interval === 'day' ? 1 : 7) * DAY_MS
    const until = Math.min(last, next - DAY_MS)
    const days = []
    for (let current = at; current <= until; current += DAY_MS) {
      const entry = byDay.get(utcDay(current))
      if (entry) {
        days.push(entry)
      }
    }
    points.push({ start: day, end: utcDay(until), ...summarize(days) })
    at = next
  }
  return { interval, points }
}

function aliases(label: string) {
  const known = new Map<string, string>()
  return (key: string | null) => {
    if (!key || key === 'unknown') {
      return 'unknown'
    }
    if (!known.has(key)) {
      known.set(key, `${label}-${known.size + 1}`)
    }
    return known.get(key)
  }
}

// Keep private model aliases and spreadsheet formulas out of exported text.
const publicModel = {
  codex:
    /^(?:gpt-\d+(?:\.\d+)?|o[134]|codex)(?:-(?:mini|nano|pro|codex|max|spark|preview|\d{4}-\d{2}-\d{2}))*$/i,
  claude:
    /^claude-(?:(?:opus|sonnet|haiku|fable|mythos)-\d{1,2}(?:[-.]\d{1,2})?|\d{1,2}(?:-\d{1,2})?-(?:opus|sonnet|haiku|fable|mythos))(?:-\d{8}|-1m)?$/i
}

export function redactedUsageCsv(provider: UsageHistoryProvider, rows: UsageDay[]): string {
  const host = aliases('machine')
  const account = aliases('account')
  const project = aliases('project')
  const session = aliases('session')
  if (isAcpHistory(provider)) {
    const model = aliases('model')
    return [
      'day_utc,machine,account,project,session,model,records,input,output,total,cache_read,cache_write,reasoning_output,source',
      ...rows.map((row) =>
        [
          utcDay(Date.parse(row.day)),
          host(row.host),
          account(row.account),
          project(row.project),
          session(row.session),
          model(row.model),
          row.count,
          row.input,
          row.output,
          row.input + row.output,
          row.cached,
          row.cacheWrite,
          row.reasoning,
          row.saved ? (provider === 'grok' ? 'saved_turn' : 'saved_response') : 'live_prompt'
        ].join(',')
      )
    ].join('\r\n')
  }
  const lines = [
    provider === 'claude'
      ? 'day_utc,machine,account,project,root,session,agent,model,effort,speed,turns,input,cache_read,cache_write,cache_write_1h,output,estimated_api_usd'
      : 'day_utc,machine,account,project,root,session,agent,model,effort,tier,events,input,cached_input,output,reasoning_output,estimated_api_usd'
  ]
  for (const row of rows) {
    lines.push(
      [
        utcDay(Date.parse(row.day)),
        host(row.host),
        account(row.account),
        project(row.project),
        session(dimensionValue(row, 'root')),
        session(row.session),
        row.agent ?? 'unknown',
        row.model && publicModel[provider].test(row.model) ? row.model : 'unknown',
        row.effort && /^(?:none|minimal|low|medium|high|xhigh|max)$/i.test(row.effort)
          ? row.effort
          : 'unknown',
        row.tier ?? 'unknown',
        row.count,
        row.input,
        row.cached,
        ...(provider === 'claude'
          ? [row.cacheWrite, row.cacheWrite1h, row.output]
          : [row.output, row.reasoning]),
        row.costUsd
      ].join(',')
    )
  }
  return lines.join('\r\n')
}
