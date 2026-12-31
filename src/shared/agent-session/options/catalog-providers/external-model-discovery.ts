import { asPlainRecord } from '../../../validation/plain-record'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import {
  type ExternalAcpAgent,
  type ExternalCatalogHarness,
  isExternalHarnessAgent
} from './agent-session-option-catalog-external'
import { parseExternalCatalogModels } from './external-model-list'

// Keep host discovery adapters out of the launch catalogs loaded by both journal workers.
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

const OFF_THINKING_WIRE_EFFORTS: Record<string, string> = { none: 'off', thinking: 'high' }

// Keep native ACP identifiers for model switches while displaying external catalog effort labels.
export function externalAcpModels(
  agent: ExternalCatalogHarness | ExternalAcpAgent,
  stdout: string
): AgentSessionModelOption[] {
  const wireEffort = (id: string) =>
    agent === 'dsh' || agent === 'mistral-vibe'
      ? (OFF_THINKING_WIRE_EFFORTS[id] ?? id)
      : agent === 'qwen-code' && id === 'thinking'
        ? 'default'
        : id
  return parseExternalCatalogModels(stdout).map((model) => {
    const levels = model.thinkingLevels ?? []
    const efforts = levels
      .map(({ id, label }) => ({ value: wireEffort(id), label }))
      .filter(
        (effort, index, all) => all.findIndex((other) => other.value === effort.value) === index
      )
    return {
      id: model.id,
      label: model.label,
      ...(model.contextWindowTokens ? { contextWindowTokens: model.contextWindowTokens } : {}),
      description: model.description,
      isDefault: !!model.isDefault,
      ...(model.terminalEffortRange ? { terminalEffortRange: model.terminalEffortRange } : {}),
      ...(isExternalHarnessAgent(agent) && model.supportsFastMode
        ? { supportsFastMode: true }
        : {}),
      efforts,
      ...(model.defaultThinkingLevel && levels.some(({ id }) => id === model.defaultThinkingLevel)
        ? { defaultEffort: wireEffort(model.defaultThinkingLevel) }
        : {})
    }
  })
}
