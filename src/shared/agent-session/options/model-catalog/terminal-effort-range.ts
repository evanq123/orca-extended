import { asPlainRecord } from '../../../validation/plain-record'

export type TerminalEffortRange = {
  min: number
  max: number
  step: number
  disabled: 0
  default: number
  presets: Record<string, number>
}

export function isNumericEffort(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d?|100)$/.test(value)
}

export function allowsExactEffort(range: TerminalEffortRange, value: number): boolean {
  return (
    value === 0 ||
    (Number.isInteger(value) &&
      value >= range.min &&
      value <= range.max &&
      (value - range.min) % range.step === 0)
  )
}

/** A separate launch capability is required. A provider's range alone says nothing about its client. */
export function readTerminalEffortRange(input: unknown): TerminalEffortRange | undefined {
  const row = asPlainRecord(input)
  const presets = asPlainRecord(row?.presets)
  if (!row || !presets || row.disabled !== 0) {
    return
  }
  const integer = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
  const { min, max, step, default: initial } = row
  if (
    !integer(min) ||
    !integer(max) ||
    !integer(step) ||
    !integer(initial) ||
    min < 1 ||
    min > max ||
    max > 100 ||
    step < 1 ||
    step > 100 ||
    (max - min) % step !== 0
  ) {
    return
  }
  const range: TerminalEffortRange = { min, max, step, disabled: 0, default: initial, presets: {} }
  const pairs = Object.entries(presets)
  if (!pairs.some(([, v]) => v === 0) || !pairs.some(([, v]) => v === initial)) {
    return
  }
  for (const [key, value] of pairs) {
    if (
      !/^[a-z][a-z0-9_-]{0,47}$/.test(key) ||
      !integer(value) ||
      !allowsExactEffort(range, value) ||
      (key === 'none' || key === 'off') !== (value === 0)
    ) {
      return
    }
    range.presets[key] = value
  }
  return range
}
