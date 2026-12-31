import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  allowsExactEffort,
  isNumericEffort,
  type TerminalEffortRange
} from '#shared/agent-session/options/model-catalog/terminal-effort-range'
import { formatEffortLabel } from '#shared/agent-session/options/catalog-providers/external-model-list'

export function TerminalEffortControl({
  range,
  current,
  disabled,
  onPick
}: {
  range: TerminalEffortRange
  current?: string
  disabled: boolean
  onPick: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [input, setInput] = useState<string | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const value = isNumericEffort(current)
    ? Number(current)
    : current && Object.hasOwn(range.presets, current)
      ? range.presets[current]!
      : range.default
  const active = drag ?? value
  const label = t('settings.agents.reasoningEffort', 'Reasoning effort')
  const off = t('agentPicker.numericOff', 'Off')
  const valid = (s: string) => isNumericEffort(s) && allowsExactEffort(range, Number(s))
  const select = (n: number) => {
    setInput(null)
    setDrag(null)
    if (!disabled && allowsExactEffort(range, n)) {
      onPick(String(n))
    }
  }
  const presets = Object.entries(range.presets).sort((a, b) => a[1] - b[1])
  const levels = [0]
  for (let n = range.min; n <= range.max; n += range.step) {
    levels.push(n)
  }
  const text = active === 0 ? off : String(active)
  const activeIndex = levels.indexOf(active)
  const invalid = input === null ? activeIndex === -1 : !valid(input)
  return (
    <div className="flex min-w-0 flex-col gap-2 px-2 py-1" role="group" aria-label={label}>
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-xs text-muted-foreground">
          {active === 0 ? off : `${range.min === 1 ? 0 : range.min}–${range.max}`}
        </span>
        <Input
          type="text"
          inputMode="numeric"
          aria-label={label}
          aria-invalid={invalid}
          density="compact"
          className="w-14 text-right"
          disabled={disabled}
          value={input ?? String(active)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setInput(event.target.value)}
          onBlur={() => {
            if (input !== null && valid(input)) {
              select(Number(input))
            } else {
              setInput(null)
            }
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              if (input !== null && valid(input)) {
                select(Number(input))
              }
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              setInput(null)
            }
          }}
        />
      </div>
      {invalid ? (
        <span role="alert" className="text-xs text-destructive">
          {t('agentPicker.invalidExactEffort', 'Choose a value on the slider.')}
        </span>
      ) : null}
      <Slider
        className="my-1"
        min={0}
        max={levels.length - 1}
        step={1}
        disabled={disabled}
        value={activeIndex === -1 ? [] : [activeIndex]}
        thumbLabels={[label]}
        thumbValueLabels={[text]}
        onKeyDown={(event) => event.stopPropagation()}
        onValueChange={([index]) => setDrag(levels[index!] ?? null)}
        onValueCommit={([index]) => {
          const next = levels[index!]
          if (next !== undefined) {
            select(next)
          }
        }}
        onPointerCancel={() => setDrag(null)}
      />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-1">
        {presets.map(([id, level]) => (
          <button
            type="button"
            key={id}
            disabled={disabled}
            aria-pressed={active === level}
            onClick={() => select(level)}
            className={cn(
              'flex h-6 min-w-0 flex-auto items-center justify-between gap-1.5 rounded-md px-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              active === level
                ? 'bg-accent font-medium text-accent-foreground'
                : 'text-muted-foreground'
            )}
          >
            <span className="truncate">{level === 0 ? off : formatEffortLabel(id)}</span>
            <span className="tabular-nums">{level}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => select(range.default)}
        className="self-start rounded px-1.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t('agentPicker.effortDefault', 'Default')} · {range.default}
      </button>
    </div>
  )
}
