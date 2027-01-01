import type { CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import {
  estimateCostUsd,
  labelClaudeModelForSpeed,
  longContextTurnTokens,
  withoutFastLabel
} from './claude-model-pricing'
import type { ClaudeUsageParsedSourceTurn } from './transcript-record-parser'

/** Dashboard input includes reads and writes. Claude's native pricing takes three disjoint counts. */
export function estimateClaudeEventCost(event: CodexEvent): number | null {
  const model = labelClaudeModelForSpeed(event.model, event.tier ?? undefined)
  const tokens = {
    inputTokens: event.input - (event.cached ?? 0) - (event.cacheWrite ?? 0),
    outputTokens: event.output,
    cacheReadTokens: event.cached ?? 0,
    cacheWriteTokens: event.cacheWrite ?? 0,
    cacheWrite1hTokens: event.cacheWrite1h ?? 0
  }
  return estimateCostUsd(model, { ...tokens, longContext: longContextTurnTokens(model, tokens) })
}

export function claudeHistoryEvent(
  turn: ClaudeUsageParsedSourceTurn,
  project: string | null
): CodexEvent {
  const event: CodexEvent = {
    ...turn.history,
    at: Date.parse(turn.timestamp),
    project,
    model: turn.model && withoutFastLabel(turn.model),
    input: turn.inputTokens + turn.cacheReadTokens + turn.cacheWriteTokens,
    cached: turn.cacheReadTokens,
    cacheWrite: turn.cacheWriteTokens,
    cacheWrite1h: turn.cacheWrite1hTokens,
    output: turn.outputTokens,
    reasoning: 0,
    costUsd: null
  }
  event.costUsd = estimateClaudeEventCost(event)
  return event
}
