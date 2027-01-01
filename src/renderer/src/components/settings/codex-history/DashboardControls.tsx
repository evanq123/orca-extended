import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { CodexDashboardData, Dimension } from './usage-history'

export function DashboardSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="xs" className="max-w-full" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function MoreRows({ remaining, show }: { remaining: number; show: () => void }) {
  const t = useTranslate()
  return remaining > 0 ? (
    <div className="border-t py-2">
      <Button size="xs" variant="ghost" onClick={show}>
        {t('fork.stats.dashboard.more', 'Show more ({{remaining}} left)', { remaining })}
      </Button>
    </div>
  ) : null
}

export function displayValue(
  t: Translate,
  hosts: CodexDashboardData['hosts'],
  dimension: Dimension,
  value: string | null
): string {
  const unknown = t('fork.stats.dashboard.unknown', 'Unknown')
  if (!value || value === 'unknown') {
    return unknown
  }
  switch (dimension) {
    case 'host':
      return hosts.find((host) => host.id === value)?.name ?? unknown
    case 'account':
      return t('fork.stats.dashboard.accountName', 'Account · {{id}}', { id: value.slice(-8) })
    case 'session':
    case 'root':
      return `…${value.slice(-10)}`
    case 'tier':
      return value === 'fast'
        ? t('fork.stats.dashboard.fast', 'Fast')
        : t('fork.stats.dashboard.standard', 'Standard')
    case 'agent':
      return value === 'parent'
        ? t('fork.stats.dashboard.parent', 'Parent')
        : t('fork.stats.dashboard.subagent', 'Subagent')
    case 'day':
    case 'effort':
    case 'model':
    case 'project':
      return value
  }
}
