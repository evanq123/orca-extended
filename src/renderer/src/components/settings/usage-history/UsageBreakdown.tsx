import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Download, X } from 'lucide-react'
import { toast } from 'sonner'
import { saveNativeChatAttachment } from '@/components/native-chat/media/files/native-chat-attachment-save'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  DashboardSelect,
  displayMetric,
  displayValue,
  metricLabels,
  MoreRows
} from './DashboardControls'
import {
  dimensionValue,
  dimensions,
  providerMetrics,
  isAcpHistory,
  type Metric,
  type UsageHistoryProvider,
  groupUsage,
  redactedUsageCsv,
  type UsageDay,
  type DashboardData,
  type Dimension,
  type Filters,
  type Period
} from './usage-history'
import { UsageChart } from './UsageChart'

function* usageCsvChunks(provider: UsageHistoryProvider, rows: UsageDay[]) {
  const bytes = new TextEncoder().encode(redactedUsageCsv(provider, rows))
  for (let i = 0; i < bytes.length; i += 64 * 1024) {
    yield bytes.subarray(i, i + 64 * 1024)
  }
}

function ExportUsage({ provider, rows }: { provider: UsageHistoryProvider; rows: UsageDay[] }) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const download = async () => {
    setSaving(true)
    try {
      await saveNativeChatAttachment(`${provider}-usage.csv`, usageCsvChunks(provider, rows))
    } catch {
      toast.error(t('fork.stats.dashboard.exportError', 'Could not save the usage CSV.'))
    }
    setSaving(false)
  }
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={saving || !rows.length}
      onClick={() => void download()}
    >
      <Download />
      {t('fork.stats.dashboard.export', 'Export redacted CSV')}
    </Button>
  )
}

type SortKey = 'label' | Metric

export function UsageBreakdown({
  provider,
  data,
  period,
  selectPeriod
}: {
  provider: UsageHistoryProvider
  data: DashboardData
  period: Period
  selectPeriod: (period: Period) => void
}) {
  const t = useTranslate()
  const [filters, setFilters] = useState<Filters>({})
  const [selected, setGroup] = useState<Dimension>('model')
  const { start, end } = period
  const { hosts, days } = data
  const reported = isAcpHistory(provider)
  const keys = useMemo(() => dimensions.filter((dimension) => dimension in filters), [filters])
  const rows = useMemo(() => {
    return days.filter(
      (row) =>
        row.day >= start &&
        row.day <= end &&
        keys.every((key) => dimensionValue(row, key) === filters[key])
    )
  }, [days, start, end, filters, keys])

  const choices = dimensions.filter((key) => {
    if (key === 'source') {
      return reported
    }
    if (key === 'effort' || key === 'tier' || (reported && (key === 'agent' || key === 'root'))) {
      return !reported && rows.some((row) => row[key] && row[key] !== 'unknown')
    }
    return !reported || (key !== 'project' && key !== 'session') || rows.some((row) => row[key])
  })
  const group = choices.includes(selected) ? selected : 'model'
  const labels: Record<Dimension, string> = {
    model: t('fork.stats.dashboard.model', 'Model'),
    effort: t('fork.stats.dashboard.effort', 'Reasoning effort'),
    tier:
      provider === 'claude'
        ? t('fork.stats.dashboard.speed', 'Speed')
        : t('fork.stats.dashboard.tier', 'Service tier'),
    agent: t('fork.stats.dashboard.agent', 'Agent role'),
    root: t('fork.stats.dashboard.root', 'Parent session'),
    session: t('fork.stats.dashboard.session', 'Session'),
    project: t('fork.stats.dashboard.project', 'Project'),
    account: t('fork.stats.dashboard.account', 'Account'),
    host: t('fork.stats.dashboard.machine', 'Machine'),
    source: t('fork.stats.dashboard.source', 'Source'),
    day: t('fork.stats.dashboard.day', 'Day')
  }
  const drill = (value: string | null) => {
    setFilters({ ...filters, [group]: value })
    const next: Partial<Record<Dimension, Dimension>> = {
      model: 'effort',
      effort: 'tier',
      agent: 'root',
      root: 'session',
      project: 'session',
      session: 'model',
      host: 'account'
    }
    const preferred = next[group]
    setGroup(
      preferred && choices.includes(preferred) && !(preferred in filters)
        ? preferred
        : (choices.find((d) => d !== group && !(d in filters)) ?? group)
    )
  }
  return (
    <>
      {keys.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {keys.map((key) => {
            const label = `${labels[key]} · ${displayValue(t, hosts, key, filters[key] ?? null)}`
            return (
              <Button
                key={key}
                variant="secondary"
                size="xs"
                className="min-w-0 max-w-full"
                aria-label={t('fork.stats.dashboard.removeFilter', 'Remove {{label}} filter', {
                  label
                })}
                onClick={() => {
                  const updated = { ...filters }
                  delete updated[key]
                  setFilters(updated)
                  setGroup(key)
                }}
              >
                <span className="truncate">{label}</span>
                <X />
              </Button>
            )
          })}
        </div>
      )}
      {rows.length > 0 ? (
        <>
          <UsageChart provider={provider} rows={rows} period={period} selectPeriod={selectPeriod} />
          <SettingsGroup
            title={t('fork.stats.dashboard.breakdown', 'Usage breakdown')}
            description={
              reported
                ? t(
                    'fork.stats.dashboard.reportedDrill',
                    'Select a name to filter the chart and table.'
                  )
                : t(
                    'fork.stats.dashboard.drill',
                    'Select a name to filter the chart and table. Parent sessions include their known subagents.'
                  )
            }
            action={
              <div className="flex flex-wrap items-center gap-2">
                <DashboardSelect<Dimension>
                  label={t('fork.stats.dashboard.groupBy', 'Group by')}
                  value={group}
                  options={choices.map((value) => ({ value, label: labels[value] }))}
                  onChange={setGroup}
                />
                <ExportUsage provider={provider} rows={rows} />
              </div>
            }
            wrapAction
          >
            <UsageTable
              key={group}
              provider={provider}
              hosts={hosts}
              group={group}
              rows={rows}
              label={labels[group]}
              drill={drill}
            />
          </SettingsGroup>
          <p className="text-xs text-muted-foreground">
            {reported
              ? t(
                  'fork.stats.dashboard.reportedRedaction',
                  'CSV uses aliases for accounts, machines, projects, sessions, and models.'
                )
              : t(
                  'fork.stats.dashboard.redaction',
                  'CSV uses aliases for accounts, machines, projects and sessions. Remote summaries omit projects and session IDs. An asterisk marks a partial cost.'
                )}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {reported
            ? t(
                'fork.stats.dashboard.noReportedRows',
                'No reported token usage matches these filters.'
              )
            : t(
                'fork.stats.dashboard.noRows',
                'No token records match. Check usage tracking or choose a different date range or machine.'
              )}
        </p>
      )}
    </>
  )
}

function UsageTable({
  provider,
  hosts,
  group,
  rows,
  label,
  drill
}: {
  provider: UsageHistoryProvider
  hosts: DashboardData['hosts']
  group: Dimension
  rows: UsageDay[]
  label: string
  drill: (value: string | null) => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: 'total',
    descending: true
  })
  const [limit, setLimit] = useState(10)
  const groups = useMemo(
    () =>
      groupUsage(rows, group)
        .map((row) => ({
          ...row,
          label: displayValue(t, hosts, group, row.value)
        }))
        .sort((a, b) => {
          const left = a[sort.key]
          const right = b[sort.key]
          if (left === null || right === null) {
            return Number(left === null) - Number(right === null)
          }
          const delta =
            typeof left === 'number' && typeof right === 'number'
              ? left - right
              : a.label.localeCompare(b.label, locale)
          return sort.descending ? -delta : delta
        }),
    [rows, group, hosts, sort, t, locale]
  )

  const metrics = providerMetrics(provider)
  const sortKeys: SortKey[] = ['label', ...metrics]
  const columns: Record<SortKey, string> = {
    ...metricLabels(t, provider),
    label,
    total: t('fork.stats.dashboard.tokens', 'Tokens'),
    cached:
      provider !== 'codex'
        ? t('fork.stats.dashboard.reads', 'Reads')
        : t('fork.stats.dashboard.cachedShort', 'Cached'),
    cacheWrite: t('fork.stats.dashboard.writes', 'Writes'),
    reasoning: t('fork.stats.dashboard.reasoningShort', 'Reasoning')
  }
  return (
    <>
      <div className="scrollbar-sleek overflow-x-auto">
        <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
          <thead>
            <tr className="text-muted-foreground">
              {sortKeys.map((key) => (
                <th
                  key={key}
                  className="py-1 first:text-left"
                  aria-sort={
                    key !== sort.key ? undefined : sort.descending ? 'descending' : 'ascending'
                  }
                >
                  <Button
                    size="xs-tight"
                    variant="ghost-inset"
                    onClick={() =>
                      setSort({
                        key,
                        descending: key === sort.key ? !sort.descending : key !== 'label'
                      })
                    }
                  >
                    {columns[key]}
                    {key === sort.key &&
                      (sort.descending ? (
                        <ArrowDown className="size-3" />
                      ) : (
                        <ArrowUp className="size-3" />
                      ))}
                  </Button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.slice(0, limit).map((item) => (
              <tr className="border-t border-border" key={JSON.stringify(item.value)}>
                <th scope="row" className="py-2 text-left">
                  <Button
                    variant="ghost-inset"
                    size="xs"
                    className="h-auto max-w-48 text-left whitespace-normal wrap-anywhere"
                    onClick={() => drill(item.value)}
                  >
                    {item.label}
                  </Button>
                </th>
                {metrics.map((key) => (
                  <td key={key} className="px-1">
                    {displayMetric(key, item[key], locale)}
                    {key === 'costUsd' && item.partial && item.costUsd !== null && '*'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MoreRows remaining={groups.length - limit} show={() => setLimit(limit + 25)} />
    </>
  )
}
