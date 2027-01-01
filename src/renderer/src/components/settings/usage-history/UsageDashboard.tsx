import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsFormControls'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { DashboardSelect } from './DashboardControls'
import { DAY_MS, providerNames, utcDay, type Period } from './usage-history'
import { QuotaHistory } from './QuotaHistory'
import { UsageBreakdown } from './UsageBreakdown'
import { sourceStatus, UsageMachines } from './UsageMachines'
import type { useUsageDashboard } from '@/components/stats/use-usage-dashboard'

type Range = '7' | '30' | '90' | 'year' | 'custom'
export type View = 'overview' | 'limits' | 'machines' | 'tracking'

export function UsageDashboard({
  state,
  now,
  view,
  setView,
  tracking
}: {
  state: ReturnType<typeof useUsageDashboard>
  now: number
  view: View
  setView: (view: View) => void
  tracking: React.ReactNode
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [range, setRange] = useState<Range>('30')
  const [custom, setCustom] = useState<Period>({
    start: utcDay(now - 29 * DAY_MS),
    end: utcDay(now)
  })
  const { data, loading, failed, provider, scope, setScope } = state
  const name = providerNames[provider]
  const today = utcDay(now)
  const yearAgo = new Date(now)
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1)
  const min = utcDay(yearAgo.getTime())
  const period =
    range === 'custom'
      ? custom
      : { start: range === 'year' ? min : utcDay(now - (Number(range) - 1) * DAY_MS), end: today }
  const valid = Boolean(
    period.start.length === 10 &&
    period.end.length === 10 &&
    period.start >= min &&
    period.end <= today &&
    period.start <= period.end
  )
  const choosePeriod = (selected: Period) => {
    setCustom(selected)
    setRange('custom')
  }
  const sources = data?.hosts.filter((host) => host.enabled || host.id === 'local') ?? []
  const source = sources.find((host) => host.id === scope)
  const all = t('fork.stats.dashboard.all', 'All machines')
  return (
    <div className="@container min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SettingsSegmentedControl<View>
          size="sm"
          ariaLabel={t('fork.stats.dashboard.title', '{{name}} usage', { name })}
          value={view}
          onChange={setView}
          options={[
            { value: 'overview', label: t('fork.stats.dashboard.overview', 'Overview') },
            { value: 'limits', label: t('fork.stats.dashboard.limits', 'Limits') },
            { value: 'machines', label: t('fork.stats.dashboard.machines', 'Machines') },
            { value: 'tracking', label: t('fork.stats.dashboard.tracking', 'Usage tracking') }
          ]}
        />
        {view !== 'tracking' && (
          <Button variant="outline" size="xs" onClick={state.refresh} disabled={loading}>
            <RefreshCw />
            {t('fork.stats.dashboard.refresh', 'Refresh')}
          </Button>
        )}
      </div>
      {view === 'tracking' ? (
        tracking
      ) : (
        <>
          {loading && (
            <DelayedLoadingStatus
              label={t('fork.stats.dashboard.loading', 'Refreshing {{name}} history…', { name })}
            />
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {t(
                'fork.stats.dashboard.refreshFailure',
                'Could not refresh {{name}} usage history.',
                { name }
              )}
            </p>
          )}
          {data &&
            (view === 'machines' ? (
              <UsageMachines data={data} actions={state} />
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <DashboardSelect
                      label={t('fork.stats.dashboard.machine', 'Machine')}
                      value={scope}
                      options={[
                        { value: 'all', label: all },
                        ...sources.map((host) => ({ value: host.id, label: host.name }))
                      ]}
                      onChange={setScope}
                    />
                    <DashboardSelect<Range>
                      label={t('fork.stats.dashboard.range', 'Date range')}
                      value={range}
                      options={[
                        { value: '7', label: t('fork.stats.dashboard.week', 'Last 7 days') },
                        { value: '30', label: t('fork.stats.dashboard.month', 'Last 30 days') },
                        { value: '90', label: t('fork.stats.dashboard.quarter', 'Last 90 days') },
                        { value: 'year', label: t('fork.stats.dashboard.year', 'Last 12 months') },
                        { value: 'custom', label: t('fork.stats.dashboard.custom', 'Custom dates') }
                      ]}
                      onChange={setRange}
                    />
                    {range === 'custom' &&
                      (['start', 'end'] as const).map((key) => (
                        <Label key={key} variant="settings">
                          {key === 'start'
                            ? t('fork.stats.dashboard.from', 'From')
                            : t('fork.stats.dashboard.to', 'To')}
                          <Input
                            type="date"
                            density="compact"
                            min={min}
                            max={today}
                            value={custom[key]}
                            aria-invalid={!valid}
                            onChange={(event) =>
                              setCustom({ ...custom, [key]: event.target.value })
                            }
                          />
                        </Label>
                      ))}
                  </div>
                  {source ? (
                    <p className="text-xs text-muted-foreground">
                      {sourceStatus(t, locale, source)}
                    </p>
                  ) : (
                    scope === 'all' && (
                      <p className="text-xs text-muted-foreground wrap-anywhere">
                        {sources
                          .map((host) => `${host.name} · ${sourceStatus(t, locale, host)}`)
                          .join(' / ')}
                      </p>
                    )
                  )}
                  {data.partial && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {t(
                        'fork.stats.dashboard.partial',
                        'Totals are incomplete. Some records overlap or a machine could not refresh.'
                      )}
                    </p>
                  )}
                </div>
                {!valid ? (
                  <p role="alert" className="text-sm text-destructive">
                    {t(
                      'fork.stats.dashboard.badRange',
                      'Choose dates in order within the last 12 months.'
                    )}
                  </p>
                ) : view === 'limits' ? (
                  <QuotaHistory
                    key={scope}
                    provider={provider}
                    data={data}
                    period={period}
                    now={now}
                  />
                ) : (
                  <UsageBreakdown
                    provider={provider}
                    key={scope}
                    data={data}
                    period={period}
                    selectPeriod={choosePeriod}
                  />
                )}
              </>
            ))}
        </>
      )}
    </div>
  )
}
