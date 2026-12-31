import { asPlainRecord } from '../../../validation/plain-record'
import { parseDshModelTuple } from '../model-catalog/dsh-model-id'
import type { CommitMessageModel } from '../../../source-control/ai/generation/commit-message-agent-spec'

export const EFFORT_LABELS: Record<string, string> = {
  none: 'None',
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  thinking: 'Thinking'
}

export function formatEffortLabel(value: string): string {
  return EFFORT_LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1)
}

function formatContextWindow(tokens: number | undefined): string {
  return !tokens || !Number.isFinite(tokens) || tokens <= 0
    ? ''
    : tokens >= 1024 * 1024
      ? `${(tokens / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')}M ctx`
      : tokens >= 1024
        ? `${Math.round(tokens / 1024)}K ctx`
        : `${tokens} ctx`
}

type RawExternalModel = {
  fast_mode?: unknown
  id?: unknown
  name?: unknown
  context_window?: unknown
  available?: unknown
  kind?: unknown
  reasoning?: { default?: unknown; options?: Record<string, unknown> }
}

export function parseTerminalLaunchCapabilities(
  stdout: string
): { model: boolean; effort: boolean } | null {
  try {
    const data = asPlainRecord(JSON.parse(stdout))
    const launch = asPlainRecord(asPlainRecord(data?.capabilities)?.terminal_launch)
    if (
      !Array.isArray(data?.models) ||
      typeof launch?.model !== 'boolean' ||
      typeof launch.effort !== 'boolean'
    ) {
      return null
    }
    return { model: launch.model, effort: launch.effort }
  } catch {
    return null
  }
}

export function parseExternalCatalogModels(stdout: string): CommitMessageModel[] {
  let parsed: { selected?: unknown; models?: unknown }
  try {
    const data: unknown = JSON.parse(stdout.trim())
    if (typeof data !== 'object' || !data || !('models' in data)) {
      return []
    }
    parsed = { models: data.models, selected: 'selected' in data ? data.selected : undefined }
  } catch {
    return []
  }
  const selected = typeof parsed.selected === 'string' ? parsed.selected : ''
  const rawModels: RawExternalModel[] = Array.isArray(parsed.models) ? parsed.models : []
  return rawModels.flatMap((item): CommitMessageModel[] => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      item.available === false ||
      (item.kind !== undefined && item.kind !== 'generation')
    ) {
      return []
    }
    const id = item.id.trim()
    const label =
      (typeof item.name === 'string' && item.name.trim()) || parseDshModelTuple(id)?.[1] || id
    const contextWindowTokens =
      typeof item.context_window === 'number' &&
      Number.isFinite(item.context_window) &&
      item.context_window > 0
        ? item.context_window
        : undefined
    const rawOptions =
      item.reasoning?.options && typeof item.reasoning.options === 'object'
        ? Object.keys(item.reasoning.options)
        : []
    const defaultThinkingLevel =
      typeof item.reasoning?.default === 'string' && rawOptions.includes(item.reasoning.default)
        ? item.reasoning.default
        : rawOptions[0]
    const description = [
      formatContextWindow(contextWindowTokens),
      rawOptions.length > 0 ? rawOptions.join(', ') : 'default reasoning'
    ]
      .filter(Boolean)
      .join(' · ')
    return [
      {
        id,
        label,
        ...(item.fast_mode === true ? { supportsFastMode: true } : {}),
        ...(description ? { description } : {}),
        ...(contextWindowTokens ? { contextWindowTokens } : {}),
        ...(selected && id === selected ? { isDefault: true } : {}),
        ...(rawOptions.length > 0
          ? {
              thinkingLevels: rawOptions.map((level) => ({
                id: level,
                label: formatEffortLabel(level)
              })),
              ...(defaultThinkingLevel ? { defaultThinkingLevel } : {})
            }
          : {})
      }
    ]
  })
}
