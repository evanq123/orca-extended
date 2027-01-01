import type {
  CodexDay,
  CodexDashboardData
} from '../../../../../shared/agent-usage/analytics/codex-history'

export type { CodexDay, CodexDashboardData }
export type Quota = CodexDashboardData['windows'][number]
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
  'day'
] as const
export type Dimension = (typeof dimensions)[number]
export const counters = ['total', 'input', 'cached', 'output', 'reasoning', 'count'] as const
export const metrics = [...counters, 'costUsd'] as const
export type Metric = (typeof metrics)[number]
export type Filters = Partial<Record<Dimension, string | null>>

export function dimensionValue(row: CodexDay, dimension: Dimension): string | null {
  if (dimension === 'account' && row.account === 'unknown') {
    return null
  }
  if (dimension === 'root' && row.agent === 'parent') {
    return row.root ?? row.session
  }
  return row[dimension]
}

type Counts = Pick<CodexDay, 'input' | 'cached' | 'output' | 'reasoning' | 'count' | 'costUsd'>

export function summarize(rows: Counts[]) {
  const totals: Counts & { total: number; partial: boolean } = {
    input: 0,
    output: 0,
    cached: 0,
    reasoning: 0,
    total: 0,
    count: 0,
    costUsd: null,
    partial: false
  }
  for (const row of rows) {
    totals.input += row.input
    totals.output += row.output
    totals.cached += row.cached
    totals.reasoning += row.reasoning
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

export function groupUsage(rows: CodexDay[], dimension: Dimension) {
  const groups = new Map<string | null, CodexDay[]>()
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

export function chartUsage(rows: CodexDay[], { start, end }: Period) {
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

// Only allow public Codex model names and fixed vocabulary in free-text columns.
export function redactedUsageCsv(rows: CodexDay[]): string {
  const host = aliases('machine')
  const account = aliases('account')
  const project = aliases('project')
  const session = aliases('session')
  const lines = [
    'day_utc,machine,account,project,root,session,agent,model,effort,tier,events,input,cached_input,output,reasoning_output,estimated_api_usd'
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
        row.model &&
        /^(?:gpt-\d+(?:\.\d+)?|o[134]|codex)(?:-(?:mini|nano|pro|codex|max|spark|preview|\d{4}-\d{2}-\d{2}))*$/i.test(
          row.model
        )
          ? row.model
          : 'unknown',
        row.effort && /^(?:none|minimal|low|medium|high|xhigh|max)$/i.test(row.effort)
          ? row.effort
          : 'unknown',
        row.tier ?? 'unknown',
        row.count,
        row.input,
        row.cached,
        row.output,
        row.reasoning,
        row.costUsd
      ].join(',')
    )
  }
  return lines.join('\r\n')
}
