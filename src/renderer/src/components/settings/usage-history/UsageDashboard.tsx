import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { DashboardSelect } from './DashboardControls'
import {
  DAY_MS,
  providerNames,
  isAcpHistory,
  utcDay,
  type DashboardData,
  type Period
} from './usage-history'
import { QuotaHistory } from './QuotaHistory'
import { UsageBreakdown } from './UsageBreakdown'
import { sourceStatus, UsageMachines } from './UsageMachines'
import type { useUsageDashboard } from '@/components/stats/use-usage-dashboard'

type Range = '7' | '30' | '90' | 'year' | 'custom'
export type View = 'overview' | 'limits' | 'machines' | 'tracking'

function useHistoryPeriod(now: number) {
  const [range, setRange] = useState<Range>('30')
  const [custom, setCustom] = useState<Period>({
    start: utcDay(now - 29 * DAY_MS),
    end: utcDay(now)
  })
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
  return { range, setRange, custom, setCustom, min, today, valid, period, choosePeriod }
}

export function UsageDashboard({
  state,
  now,
  view,
  setView,
  tracking,
  localLimits
}: {
  state: ReturnType<typeof useUsageDashboard>
  now: number
  view: View
  setView: (view: View) => void
  tracking: React.ReactNode
  localLimits?: React.ReactNode
}) {
  const t = useTranslate()
  const { data, loading, failed, provider, scope } = state
  const name = providerNames[provider]
  const reported = isAcpHistory(provider)
  const trackingHelp = t(
    'fork.stats.dashboard.reportedTrackingHelp',
    'Import up to 12 months of saved {{name}} usage on this computer once, then track new Orca Chat prompts and available quota readings.',
    { name }
  )
  const dates = useHistoryPeriod(now)
  const { valid, period, choosePeriod } = dates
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
        {(view !== 'tracking' || reported) && (
          <Button variant="outline" size="xs" onClick={state.refresh} disabled={loading}>
            <RefreshCw />
            {reported
              ? t('fork.stats.dashboard.refreshHistory', 'Refresh history')
              : t('fork.stats.dashboard.refresh', 'Refresh')}
          </Button>
        )}
      </div>
      {(view !== 'tracking' || reported) && (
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
        </>
      )}
      {view === 'tracking' ? (
        reported ? (
          data && (
            <SettingsGroup>
              <SettingsSwitchRow
                label={t(
                  'fork.stats.dashboard.reportedTracking',
                  'Track {{name}} usage on this computer',
                  {
                    name
                  }
                )}
                description={trackingHelp}
                checked={data.trackingEnabled ?? false}
                disabled={loading}
                onChange={state.setTracking}
              />
            </SettingsGroup>
          )
        ) : (
          tracking
        )
      ) : (
        <>
          {view === 'limits' && scope === 'local' && localLimits}
          {data &&
            (view === 'machines' ? (
              <UsageMachines data={data} actions={state} />
            ) : (
              <>
                <HistoryFilters
                  state={state}
                  data={data}
                  dates={dates}
                  view={view}
                  setView={setView}
                />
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

function HistoryFilters({
  state,
  data,
  dates,
  view,
  setView
}: {
  state: ReturnType<typeof useUsageDashboard>
  data: DashboardData
  dates: ReturnType<typeof useHistoryPeriod>
  view: View
  setView: (value: View) => void
}) {
  const t = useTranslate()
  const { range, setRange, custom, setCustom, min, today, valid } = dates
  const locale = useIntlLocale()
  const { provider, scope, setScope } = state
  const reported = isAcpHistory(provider)
  const sources = data.hosts.filter((host) => host.enabled || host.id === 'local')
  const source = sources.find((host) => host.id === scope)
  const all = t('fork.stats.dashboard.all', 'All machines')
  return (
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
                onChange={(event) => setCustom({ ...custom, [key]: event.target.value })}
              />
            </Label>
          ))}
      </div>
      {source ? (
        <p className="text-xs text-muted-foreground">{sourceStatus(t, locale, source)}</p>
      ) : (
        scope === 'all' && (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {sources.map((host) => `${host.name} · ${sourceStatus(t, locale, host)}`).join(' / ')}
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
      {reported && scope === 'local' && !data.trackingEnabled && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs text-muted-foreground">
            {t(
              'fork.stats.dashboard.reportedTrackingOff',
              'Usage tracking is off on this computer.'
            )}
          </p>
          <Button variant="link" size="xs" onClick={() => setView('tracking')}>
            {t('fork.stats.dashboard.tracking', 'Usage tracking')}
          </Button>
        </div>
      )}
      {reported && data.backfillIncomplete && (scope === 'local' || scope === 'all') && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'fork.stats.dashboard.incompleteHistory',
            'Some saved records were unreadable or incomplete. Totals include only verified counts.'
          )}
        </p>
      )}
      {reported && view === 'overview' && (
        <p className="text-xs text-muted-foreground">
          {provider === 'grok'
            ? t(
                'fork.stats.dashboard.grokSavedCoverage',
                'Records include saved Grok turns and live Orca prompts. Group by Source to separate them.'
              )
            : t(
                'fork.stats.dashboard.agySavedCoverage',
                'Records include saved Antigravity responses and live Orca prompts. One prompt can produce several responses. Group by Source to separate them.'
              )}
        </p>
      )}
    </div>
  )
}
