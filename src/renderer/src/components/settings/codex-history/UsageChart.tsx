import { useMemo, useState } from 'react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatCost, formatTokens } from '@/components/stats/usage-formatters'
import { DashboardSelect } from './DashboardControls'
import {
  chartUsage,
  summarize,
  metrics,
  type Metric,
  type CodexDay,
  type Period
} from './usage-history'

export function UsageChart({
  rows,
  period,
  selectPeriod
}: {
  rows: CodexDay[]
  period: Period
  selectPeriod: (period: Period) => void
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [metric, setMetric] = useState<Metric>('total')
  const [hover, setHover] = useState<string>()
  const { start, end } = period
  const { interval, points } = useMemo(() => chartUsage(rows, { start, end }), [rows, start, end])
  const totals = useMemo(() => summarize(rows), [rows])
  const sessions = useMemo(
    () => new Set(rows.map((row) => row.session).filter(Boolean)).size,
    [rows]
  )
  const labels: Record<Metric, string> = {
    total: t('fork.stats.dashboard.total', 'Total tokens'),
    input: t('fork.stats.dashboard.input', 'Input'),
    cached: t('fork.stats.dashboard.cached', 'Cached input'),
    output: t('fork.stats.dashboard.output', 'Output'),
    reasoning: t('fork.stats.dashboard.reasoning', 'Reasoning output'),
    count: t('fork.stats.dashboard.events', 'Events'),
    costUsd: t('fork.stats.dashboard.cost', 'Est. API cost')
  }
  const peak = Math.max(...points.map((p) => p[metric] ?? 0)) || 1
  const format = (value: number | undefined | null) =>
    value == null ? '—' : metric === 'costUsd' ? formatCost(value) : value.toLocaleString(locale)
  const active = points.find((p) => p.start === hover)
  const span = ({ start, end }: Period) => (start === end ? start : `${start} – ${end}`)
  return (
    <SettingsGroup
      title={
        interval === 'month'
          ? t('fork.stats.dashboard.monthlyUsage', 'Monthly usage')
          : interval === 'week'
            ? t('fork.stats.dashboard.weeklyUsage', 'Weekly usage')
            : t('fork.stats.dashboard.daily', 'Daily usage')
      }
      description={t(
        'fork.stats.dashboard.pickDay',
        'Select a bar to narrow the UTC date range. Gaps indicate no recorded usage.'
      )}
      action={
        <DashboardSelect<Metric>
          label={t('fork.stats.dashboard.metric', 'Chart metric')}
          value={metric}
          onChange={setMetric}
          options={metrics.map((value) => ({ value, label: labels[value] }))}
        />
      }
      wrapAction
    >
      <div className="space-y-3 py-4 tabular-nums">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
          <span>{span(active ?? period)}</span>
          <span>
            {labels[metric]} ·{' '}
            <strong className="text-foreground">
              {format(active ? active[metric] : totals[metric])}
            </strong>
          </span>
        </div>
        <div
          className="flex h-28 items-end justify-center border-y border-border"
          onMouseLeave={() => setHover(undefined)}
        >
          {points.map((point) => (
            <Button
              key={point.start}
              variant="ghost-inset"
              size="inline"
              className="group h-full min-w-0 max-w-12 flex-1 items-end"
              disabled={point.count === 0}
              aria-label={[span(point), labels[metric], format(point[metric])].join(' · ')}
              onFocus={() => setHover(point.start)}
              onBlur={() => setHover(undefined)}
              onMouseEnter={() => setHover(point.start)}
              onClick={() => selectPeriod({ start: point.start, end: point.end })}
            >
              <span
                className="w-4/5 rounded-t-sm bg-foreground/60 group-hover:bg-foreground group-focus-visible:bg-foreground"
                style={{
                  height: `${((point[metric] ?? 0) / peak) * 100}%`,
                  minHeight: point[metric] ? 2 : 0
                }}
              />
            </Button>
          ))}
        </div>
        <div className="flex justify-between text-2xs text-muted-foreground">
          <span>{start}</span>
          {start !== end && <span>{end}</span>}
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 @md:grid-cols-4">
          {metrics.map((key) => (
            <div key={key}>
              <dt className="text-xs text-muted-foreground">{labels[key]}</dt>
              <dd className="text-sm font-medium">
                {key === 'costUsd' ? formatCost(totals.costUsd) : formatTokens(totals[key], locale)}
              </dd>
            </div>
          ))}
          <div>
            <dt className="text-xs text-muted-foreground">
              {t('fork.stats.dashboard.knownSessions', 'Known sessions')}
            </dt>
            <dd className="text-sm font-medium">
              {sessions ? sessions.toLocaleString(locale) : '—'}
            </dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          {t(
            'fork.stats.dashboard.includes',
            'Input includes cached tokens. Output includes reasoning. API estimates exclude subscription charges.'
          )}
          {totals.partial &&
            ` ${t('fork.stats.dashboard.partialCost', 'Some usage has no price.')}`}
        </p>
      </div>
    </SettingsGroup>
  )
}
