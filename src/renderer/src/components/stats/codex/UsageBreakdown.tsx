import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Download, X } from 'lucide-react'
import { toast } from 'sonner'
import { saveNativeChatAttachment } from '@/components/native-chat/media/files/native-chat-attachment-save'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatCost, formatTokens } from '../usage-formatters'
import { DashboardSelect, displayValue, MoreRows } from './DashboardControls'
import {
  dimensionValue,
  dimensions,
  metrics,
  counters,
  groupUsage,
  redactedUsageCsv,
  type CodexDay,
  type CodexDashboardData,
  type Dimension,
  type Filters,
  type Period
} from './usage-history'
import { UsageChart } from './UsageChart'

function ExportUsage({ rows }: { rows: CodexDay[] }) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const download = async () => {
    setSaving(true)
    try {
      const bytes = new TextEncoder().encode(redactedUsageCsv(rows))
      function* chunks() {
        for (let i = 0; i < bytes.length; i += 64 * 1024) {
          yield bytes.subarray(i, i + 64 * 1024)
        }
      }
      await saveNativeChatAttachment('codex-usage.csv', chunks())
    } catch {
      toast.error(t('fork.stats.dashboard.exportError', 'Could not save the usage CSV.'))
    } finally {
      setSaving(false)
    }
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

const sortKeys = ['label', ...metrics] as const
type SortKey = (typeof sortKeys)[number]

export function UsageBreakdown({
  data,
  period,
  selectPeriod
}: {
  data: CodexDashboardData
  period: Period
  selectPeriod: (period: Period) => void
}) {
  const t = useTranslate()
  const [filters, setFilters] = useState<Filters>({})
  const [group, setGroup] = useState<Dimension>('model')
  const { start, end } = period
  const { hosts, days } = data
  const keys = useMemo(() => dimensions.filter((dimension) => dimension in filters), [filters])
  const rows = useMemo(() => {
    return days.filter(
      (row) =>
        row.day >= start &&
        row.day <= end &&
        keys.every((key) => dimensionValue(row, key) === filters[key])
    )
  }, [days, start, end, filters, keys])

  const labels: Record<Dimension, string> = {
    model: t('fork.stats.dashboard.model', 'Model'),
    effort: t('fork.stats.dashboard.effort', 'Reasoning effort'),
    tier: t('fork.stats.dashboard.tier', 'Service tier'),
    agent: t('fork.stats.dashboard.agent', 'Agent role'),
    root: t('fork.stats.dashboard.root', 'Parent session'),
    session: t('fork.stats.dashboard.session', 'Session'),
    project: t('fork.stats.dashboard.project', 'Project'),
    account: t('fork.stats.dashboard.account', 'Account'),
    host: t('fork.stats.dashboard.machine', 'Machine'),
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
      preferred && !(preferred in filters)
        ? preferred
        : (dimensions.find((d) => d !== group && !(d in filters)) ?? group)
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
          <UsageChart rows={rows} period={period} selectPeriod={selectPeriod} />
          <SettingsGroup
            title={t('fork.stats.dashboard.breakdown', 'Usage breakdown')}
            description={t(
              'fork.stats.dashboard.drill',
              'Select a name to filter the chart and table. Parent sessions include their known subagents.'
            )}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <DashboardSelect<Dimension>
                  label={t('fork.stats.dashboard.groupBy', 'Group by')}
                  value={group}
                  options={dimensions.map((value) => ({ value, label: labels[value] }))}
                  onChange={setGroup}
                />
                <ExportUsage rows={rows} />
              </div>
            }
            wrapAction
          >
            <UsageTable
              key={group}
              hosts={hosts}
              group={group}
              rows={rows}
              label={labels[group]}
              drill={drill}
            />
          </SettingsGroup>
          <p className="text-xs text-muted-foreground">
            {t(
              'fork.stats.dashboard.redaction',
              'CSV uses aliases for accounts, machines, projects and sessions. Remote summaries omit projects and session IDs. An asterisk marks a partial cost.'
            )}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t(
            'fork.stats.dashboard.noRows',
            'No token records match. Check usage tracking or choose a different date range or machine.'
          )}
        </p>
      )}
    </>
  )
}

function UsageTable({
  hosts,
  group,
  rows,
  label,
  drill
}: {
  hosts: CodexDashboardData['hosts']
  group: Dimension
  rows: CodexDay[]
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

  const columns: Record<SortKey, string> = {
    label,
    total: t('fork.stats.dashboard.tokens', 'Tokens'),
    input: t('fork.stats.dashboard.input', 'Input'),
    cached: t('fork.stats.dashboard.cachedShort', 'Cached'),
    output: t('fork.stats.dashboard.output', 'Output'),
    reasoning: t('fork.stats.dashboard.reasoningShort', 'Reasoning'),
    count: t('fork.stats.dashboard.events', 'Events'),
    costUsd: t('fork.stats.dashboard.cost', 'Est. API cost')
  }
  return (
    <>
      {' '}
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
                    size="xs"
                    variant="ghost-inset"
                    className="gap-1 px-1"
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
                <th scope="row" className="text-left">
                  <Button
                    variant="ghost-inset"
                    size="xs"
                    className="h-auto max-w-48 px-1 py-2 text-left whitespace-normal wrap-anywhere"
                    onClick={() => drill(item.value)}
                  >
                    {item.label}
                  </Button>
                </th>
                {counters.map((key) => (
                  <td key={key} className="px-1">
                    {key === 'count'
                      ? item.count.toLocaleString(locale)
                      : formatTokens(item[key], locale)}
                  </td>
                ))}
                <td className="px-1">
                  {formatCost(item.costUsd)}
                  {item.partial && item.costUsd !== null && '*'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MoreRows remaining={groups.length - limit} show={() => setLimit(limit + 25)} />
    </>
  )
}
