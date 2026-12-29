import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { getConnectionStatus } from './gemini-budget-connection'
import { ProviderIcon } from './provider-usage-labels'
import { useEffect, useState } from 'react'
import type { BudgetView, BudgetReport } from '#shared/agent-usage/provider-budget'
import { cn } from '@/lib/class-names'

export function useProviderBudgets(enabled: boolean) {
  const [reports, setReports] = useState<BudgetView[]>([])
  useEffect(() => {
    if (!enabled || !window.api?.rateLimits?.getProviderBudgets) {
      return
    }
    const requestState = { version: 0 }
    const refresh = () => {
      requestState.version += 1
      const requested = requestState.version
      void window.api.rateLimits
        .getProviderBudgets?.()
        .then((values) => {
          if (requested === requestState.version) {
            setReports(values)
          }
        })
        .catch(() => {
          if (requested === requestState.version) {
            setReports([])
          }
        })
    }
    const unsubscribe = window.api.rateLimits.onProviderBudgetsChanged?.(refresh)
    refresh()
    return () => {
      requestState.version += 1
      unsubscribe?.()
      setReports([])
    }
  }, [enabled])
  return enabled ? reports : []
}
function budgetAmount(r: BudgetReport) {
  const money = new Intl.NumberFormat(getIntlLocale(), { style: 'currency', currency: r.currency })
  return [money.format(r.cost), money.format(r.target)].join(' / ')
}
function Age({ at, now }: { at: number; now: number }) {
  const t = useTranslate()

  const delta = Math.max(0, Math.floor((now - at) / 60000))
  const time = new Date(at)
  const exact = time.toLocaleString(useIntlLocale(), { dateStyle: 'medium', timeStyle: 'long' })
  return (
    <time dateTime={time.toISOString()} title={exact} aria-label={exact}>
      {delta < 1
        ? t('fork.GeminiBudgetStatus.7ddb44d8a5', 'just now')
        : delta < 60
          ? t('fork.GeminiBudgetStatus.b6a6dd01d8', '{{value0}} min ago', { value0: delta })
          : delta < 1440
            ? t('fork.GeminiBudgetStatus.9ee59986a1', '{{value0}} hr ago', {
                value0: Math.floor(delta / 60)
              })
            : t('fork.GeminiBudgetStatus.f5ab2b9a3b', '{{value0}} days ago', {
                value0: Math.floor(delta / 1440)
              })}
    </time>
  )
}
const stripes = {
  backgroundImage: 'repeating-linear-gradient(120deg, transparent 0 3px, var(--background) 3px 5px)'
}
function amountWithEstimate(report: BudgetReport, estimate = 0) {
  return estimate > 0
    ? `≈${budgetAmount({ ...report, cost: report.cost + estimate })}`
    : budgetAmount(report)
}

function Meter({
  confirmed,
  percent,
  label
}: {
  confirmed: number
  percent: number
  label: string
}) {
  const clamped = Math.max(0, Math.min(100, percent))
  const solid = Math.max(0, Math.min(clamped, confirmed))
  const color =
    percent >= 100 ? 'bg-destructive' : percent >= 80 ? 'bg-status-warning' : 'bg-status-success'
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className="flex h-1.5 overflow-hidden rounded-full bg-foreground/10"
    >
      <div className={color} style={{ width: `${solid}%` }} />
      {clamped > solid && (
        <div className={color} style={{ ...stripes, width: `${clamped - solid}%` }} />
      )}
    </div>
  )
}
export function budgetDescription(view: BudgetView) {
  return [
    'Gemini API',
    view.report && amountWithEstimate(view.report, view.estimatedUsd),
    getConnectionStatus()[view.status].label
  ]
    .filter(Boolean)
    .join(' · ')
}

export function GeminiBudgetChip({ view, compact }: { view: BudgetView; compact: boolean }) {
  const t = useTranslate()

  const { report, status } = view
  const { icon: StatusIcon } = getConnectionStatus(t)[status]
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
      <ProviderIcon provider="gemini" size={12} />
      {report && !compact
        ? amountWithEstimate(report, view.estimatedUsd)
        : t('fork.GeminiBudgetStatus.c8e5998f6a', 'API')}
      {status !== 'ready' && (
        <StatusIcon
          aria-hidden="true"
          className={cn(
            'size-3',
            status === 'connecting' && 'animate-spin',
            (status === 'stale' || status === 'error') && 'text-status-warning-text'
          )}
        />
      )}
    </span>
  )
}

export function monthlyBudgetLabel(view: BudgetView) {
  if (view.report) {
    return translate('fork.GeminiBudgetStatus.5a7ba8b4eb', '{{value0}} this month{{value1}}', {
      value0: amountWithEstimate(view.report, view.estimatedUsd),
      value1: view.status === 'stale' ? ' · stale' : ''
    })
  }
  return view.status === 'waiting'
    ? 'Waiting for first report'
    : getConnectionStatus()[view.status].label
}

function budgetFigures(view: BudgetView, locale: string) {
  const { report } = view
  const estimate = view.estimatedUsd ?? 0
  const money = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: report?.currency ?? 'USD'
  })
  const extra = estimate < 0.01 ? `<${money.format(0.01)}` : money.format(estimate)
  const confirmed = report ? (100 * report.cost) / report.target : 0
  const pct = report ? (100 * (report.cost + estimate)) / report.target : 0
  return { estimate, money, extra, confirmed, pct }
}

export function ProviderBudgetStatus({ view }: { view: BudgetView }) {
  const t = useTranslate()
  const [now, setNow] = useState(Date.now)
  useEffect(
    () => installWindowVisibilityInterval({ run: () => setNow(Date.now()), intervalMs: 30000 }),
    []
  )
  const { report, status } = view
  const { label, icon: StatusIcon } = getConnectionStatus(t)[status]
  const { estimate, extra, confirmed, pct } = budgetFigures(view, useIntlLocale())
  return (
    <div className="space-y-1.5 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
        <span className="inline-flex items-center gap-1.5" title={view.pluginId}>
          {view.provider === 'gemini' ? (
            <>
              <ProviderIcon provider="gemini" size={14} />
              {t('fork.GeminiBudgetStatus.2a01618200', 'Gemini API · Monthly')}
            </>
          ) : (
            view.provider
          )}
        </span>
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <StatusIcon className="size-3" />
          {label}
        </span>
      </div>
      {report && (
        <>
          <div className="flex justify-between gap-2 tabular-nums">
            <span>{amountWithEstimate(report, estimate)}</span>
            <span>{pct.toFixed(1)}%</span>
          </div>
          <Meter confirmed={confirmed} percent={pct} label={monthlyBudgetLabel(view)} />
          <div className="text-muted-foreground">
            {t('fork.providerBudget.published', 'Published')}{' '}
            <Age at={Date.parse(report.published)} now={now} />
          </div>
        </>
      )}
      {view.turns !== undefined && (
        <div className="text-muted-foreground">
          {t('fork.providerBudget.activity', 'Recent turns {{count}}', { count: view.turns })}
          {estimate > 0 && <> · ≈{extra}</>}
          {view.pricedTurns !== undefined && view.pricedTurns < view.turns && (
            <>
              {' '}
              · {view.turns - view.pricedTurns}{' '}
              {t('fork.GeminiBudgetStatus.b894c55492', 'unpriced')}
            </>
          )}
        </div>
      )}
      {view.error && (
        <p role="status" className="break-words text-status-warning-text">
          {view.error}
        </p>
      )}
    </div>
  )
}
