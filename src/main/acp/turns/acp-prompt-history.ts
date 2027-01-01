import { win32 } from 'node:path'
import type { AcpHistoryProvider, CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import { acpHistoryFingerprint, grokTotals } from '../../codex-history/acp-counters'
import { opaqueAntigravityAccount } from '../../codex-history/identity'
import type { PromptResponse, Usage } from '../generated/acp-protocol.generated'

type Prompt = {
  id: string
  sessionId: string
  at: number
  cwd: string
  model?: string
  accountId?: string
}

function acpTotals(usage: Usage, model: string | null) {
  const { inputTokens, outputTokens, totalTokens } = usage
  const cached = usage.cachedReadTokens ?? 0
  const cacheWrite = usage.cachedWriteTokens ?? 0
  const reasoning = usage.thoughtTokens ?? 0
  if (
    ![inputTokens, outputTokens, totalTokens, cached, cacheWrite, reasoning].every(
      (value) => Number.isSafeInteger(value) && value >= 0
    )
  ) {
    return
  }
  // ACP agents differ on whether cache and thoughts are already included. Require an exact split.
  const cache = cached + cacheWrite
  const extra = totalTokens - inputTokens - outputTokens
  let input = inputTokens
  let output = outputTokens
  if (extra === cache + reasoning) {
    input += cache
    output += reasoning
  } else if (extra === cache && cache !== reasoning) {
    input += cache
  } else if (extra === reasoning && cache !== reasoning) {
    output += reasoning
  } else if (extra !== 0) {
    return
  }
  return {
    input,
    output,
    cached: usage.cachedReadTokens ?? null,
    cacheWrite: usage.cachedWriteTokens ?? null,
    reasoning: usage.thoughtTokens ?? null,
    model
  }
}

export function acpPromptHistoryEvent(
  provider: AcpHistoryProvider,
  result: PromptResponse,
  prompt: Prompt
): CodexEvent | undefined {
  const { at, id, sessionId, cwd, accountId } = prompt
  const model =
    typeof result._meta?.modelId === 'string' ? result._meta.modelId : (prompt.model ?? null)
  const totals =
    provider === 'grok' && result._meta?.usage != null
      ? grokTotals(result._meta.usage, model)
      : result.usage && acpTotals(result.usage, model)
  if (!totals || !id || !sessionId) {
    return
  }
  const { input, output, cached, cacheWrite, reasoning } = totals
  if (
    !Number.isSafeInteger(input + output) ||
    input + output === 0 ||
    (cached ?? 0) + (cacheWrite ?? 0) > input ||
    (reasoning ?? 0) > output
  ) {
    return
  }
  const session = acpHistoryFingerprint(provider, sessionId)
  return {
    ...totals,
    at,
    key: acpHistoryFingerprint(provider, sessionId, id),
    session,
    root: session,
    project: win32.basename(cwd) || null,
    agent: 'parent',
    account: provider === 'antigravity' && accountId ? opaqueAntigravityAccount(accountId) : null,
    tier: null,
    effort: null,
    costUsd: null
  }
}
