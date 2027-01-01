import { useState } from 'react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { SettingsBadge } from '@/components/settings/form-controls/SettingsFormControls'
import { Progress } from '@/components/ui/progress'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { DashboardSelect, displayValue, MoreRows } from './DashboardControls'
import {
  utcDay,
  providerNames,
  isAcpHistory,
  type UsageHistoryProvider,
  type DashboardData,
  type Period,
  type Quota
} from './usage-history'

function poolLabel(t: Translate, row: Quota): string | undefined {
  if (row.window.startsWith('gemini-')) {
    return t('fork.stats.dashboard.geminiPool', 'Gemini')
  }
  if (row.window.startsWith('3p-')) {
    return t('fork.stats.dashboard.thirdPartyPool', 'Third-party models')
  }
  const pool = /^pool-([a-f0-9]{16})-/.exec(row.window)
  return pool ? t('fork.stats.dashboard.pool', 'Pool {{id}}', { id: pool[1].slice(-8) }) : undefined
}

function windowLabel(t: Translate, row: Quota, number: (value: number) => string): string {
  if (row.window === 'fableWeekly') {
    return t('fork.stats.dashboard.fableWeekly', 'Fable weekly limit')
  }
  if (row.minutes === 300) {
    return t('fork.stats.dashboard.fiveHour', '5-hour limit')
  }
  if (row.minutes === 10080 || (row.minutes === null && row.window === 'weekly')) {
    return t('fork.stats.dashboard.weekly', 'Weekly limit')
  }
  if (row.window === 'monthly' && (row.minutes === null || row.minutes === 43200)) {
    return t('fork.stats.dashboard.monthly', 'Monthly limit')
  }
  if (row.minutes) {
    return t('fork.stats.dashboard.minutes', '{{minutes}} min limit', {
      minutes: number(row.minutes)
    })
  }
  if (row.window === 'session') {
    return t('fork.stats.dashboard.sessionLimit', 'Session limit')
  }
  return row.window === 'unknown' || row.window.endsWith('-unknown')
    ? t('fork.stats.dashboard.unspecifiedPeriod', 'Unspecified period')
    : row.window
}

function readingSource(t: Translate, provider: UsageHistoryProvider, source: Quota['source']) {
  switch (source) {
    case 'legacy':
      return t('fork.stats.dashboard.chartCache', 'Chart cache')
    case 'cli':
      return provider === 'antigravity'
        ? t('fork.stats.dashboard.antigravityCli', 'Antigravity CLI')
        : t('fork.stats.dashboard.grokCli', 'Grok CLI')
    case 'oauth':
      return provider === 'grok' ? t('fork.stats.dashboard.grokBilling', 'Grok billing') : undefined
    case undefined:
      return undefined
  }
}

function WindowReading({
  provider,
  row,
  hosts,
  now,
  current
}: {
  provider: UsageHistoryProvider
  row: Quota
  hosts: DashboardData['hosts']
  now: number
  current: boolean
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const date = (at: number) =>
    new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 })
  const host = hosts.find((source) => source.id === row.host)
  const account = displayValue(t, hosts, 'account', row.account)
  const pool = provider === 'antigravity' ? poolLabel(t, row) : undefined
  const window = [pool, windowLabel(t, row, number)].filter(Boolean).join(' · ')
  const source = isAcpHistory(provider) ? readingSource(t, provider, row.source) : undefined

  const live = host?.status === 'live'
  const fresh =
    live && !row.incomplete && row.account !== 'unknown' && now - row.lastAt <= 30 * 60_000
  const projected =
    fresh &&
    row.exhaustAt !== null &&
    row.exhaustAt > now &&
    row.resetAt !== null &&
    row.exhaustAt < row.resetAt
      ? row.exhaustAt
      : null
  return (
    <div data-settings-row="" className="space-y-2 py-3 text-xs tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{window}</span>
          {row.incomplete && (
            <SettingsBadge>{t('fork.stats.dashboard.incomplete', 'Incomplete')}</SettingsBadge>
          )}
          {!live && (
            <SettingsBadge>{t('fork.stats.dashboard.cachedReading', 'Cached')}</SettingsBadge>
          )}
        </div>
        <span>
          {current && fresh
            ? t('fork.stats.dashboard.used', '{{used}}% used · {{remaining}}% left', {
                used: number(row.used),
                remaining: number(100 - row.used)
              })
            : t('fork.stats.dashboard.usedObserved', '{{used}}% used when observed', {
                used: number(row.used)
              })}
        </span>
      </div>
      <Progress value={row.used} aria-label={window} className="h-1.5" />
      <div className="flex flex-wrap justify-between gap-x-2 gap-y-1 text-muted-foreground">
        <span className="wrap-anywhere">
          {[account, host?.name, source].filter(Boolean).join(' · ')}
        </span>
        <span>
          {row.resetAt !== null
            ? t('fork.stats.dashboard.reset', 'Reset · {{date}}', { date: date(row.resetAt) })
            : t('fork.stats.dashboard.noReset', 'Reset time unknown')}
        </span>
      </div>
      <p className="text-muted-foreground">
        {t('fork.stats.dashboard.sample', '{{samples}} observations · {{first}} – {{last}}', {
          samples: row.samples,
          first: date(row.firstAt),
          last: date(row.lastAt)
        })}
      </p>
      {current && (
        <p>
          {fresh && row.pointsPerHour !== null
            ? t('fork.stats.dashboard.pace', '{{rate}} percentage points/hour', {
                rate: number(row.pointsPerHour)
              })
            : t('fork.stats.dashboard.noPace', 'Pace unknown')}
          {' · '}
          {projected !== null
            ? t('fork.stats.dashboard.forecast', 'Projected limit at {{date}}', {
                date: date(projected)
              })
            : row.used >= 100
              ? t('fork.stats.dashboard.atLimit', 'At limit when observed')
              : t('fork.stats.dashboard.noForecast', 'No projection before reset')}
        </p>
      )}
    </div>
  )
}

export function QuotaHistory({
  provider,
  data,
  period,
  now
}: {
  provider: UsageHistoryProvider
  data: DashboardData
  period: Period
  now: number
}) {
  const t = useTranslate()
  const [limit, setLimit] = useState(8)
  const [selected, setAccount] = useState('all')
  const accounts = Array.from(new Set(data.windows.map((row) => row.account)))
  const account = accounts.includes(selected) ? selected : 'all'
  const windows = data.windows
    .filter((row) => account === 'all' || row.account === account)
    .sort((a, b) => b.lastAt - a.lastAt)
  const current = windows.filter((row) => row.resetAt !== null && row.resetAt > now)
  const history = windows.filter((row) => {
    const day = utcDay(row.lastAt)
    return (row.resetAt === null || row.resetAt <= now) && day >= period.start && day <= period.end
  })
  const reading = (row: Quota) => (
    <WindowReading
      key={JSON.stringify([
        row.host,
        row.account,
        row.window,
        row.minutes,
        row.resetAt,
        row.firstAt
      ])}
      provider={provider}
      row={row}
      hosts={data.hosts}
      now={now}
      current={row.resetAt !== null && row.resetAt > now}
    />
  )
  return (
    <>
      <SettingsGroup
        title={
          <>
            {providerNames[provider]} · {t('fork.stats.dashboard.current', 'Current limits')}
          </>
        }
        description={
          isAcpHistory(provider)
            ? t(
                'fork.stats.dashboard.reportedLimits',
                'Shows quota readings already available to Orca. Forecasts require recent readings in the same reset window. Reset times are local.'
              )
            : t(
                'fork.stats.dashboard.projected',
                'Shows the last observed values, including cached readings. Projections use recent provider percentages. Reset times are local.'
              )
        }
        action={
          <DashboardSelect
            label={t('fork.stats.dashboard.account', 'Account')}
            value={account}
            onChange={setAccount}
            options={[
              { value: 'all', label: t('fork.stats.dashboard.allAccounts', 'All accounts') },
              ...accounts.map((value) => ({
                value,
                label: displayValue(t, data.hosts, 'account', value)
              }))
            ]}
          />
        }
        wrapAction
      >
        {current.length ? (
          current.map(reading)
        ) : (
          <p className="py-3 text-sm text-muted-foreground">
            {isAcpHistory(provider)
              ? t(
                  'fork.stats.dashboard.noReportedCurrent',
                  'No unexpired windows have been recorded.'
                )
              : t(
                  'fork.stats.dashboard.noCurrent',
                  'No unexpired windows. Refresh to check for new observations.'
                )}
          </p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t('fork.stats.dashboard.history', 'Reset history')}
        description={t(
          'fork.stats.dashboard.historyRange',
          'Ended windows and unknown reset times, filtered by the last observation date in UTC. Incomplete windows lack coverage or account details.'
        )}
      >
        {history.length ? (
          history.slice(0, limit).map(reading)
        ) : (
          <p className="py-3 text-sm text-muted-foreground">
            {t('fork.stats.dashboard.noHistory', 'No past readings for these dates.')}
          </p>
        )}
        <MoreRows remaining={history.length - limit} show={() => setLimit(limit + 20)} />
      </SettingsGroup>
    </>
  )
}
