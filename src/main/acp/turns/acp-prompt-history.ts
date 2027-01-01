import { createHash } from 'node:crypto'
import { win32 } from 'node:path'
import { z } from 'zod'
import type { AcpHistoryProvider, CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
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

const grokUsage = lazyZodSchema(() => {
  const count = z.number().int().nonnegative()
  const counters = z.object({
    inputTokens: count,
    outputTokens: count,
    totalTokens: count.optional(),
    cachedReadTokens: count.optional(),
    cacheCreationTokens: count.optional(),
    reasoningTokens: count.optional()
  })
  return counters.extend({
    modelUsage: z.record(z.string(), counters).optional(),
    usageIsIncomplete: z.boolean().optional()
  })
})

// Grok's outer _meta describes the last model call. Only _meta.usage covers the entire prompt.
function grokTotals(value: unknown, model: string | null) {
  const usage = grokUsage.safeParse(value).data
  if (!usage || usage.usageIsIncomplete) {
    return
  }
  const { inputTokens: input, outputTokens: output, totalTokens } = usage
  if (totalTokens !== undefined && totalTokens !== input + output) {
    return
  }
  const models = Object.keys(usage.modelUsage ?? {})
  return {
    model: models.length > 1 ? null : (models[0] ?? model),
    input,
    output,
    cached: usage.cachedReadTokens ?? null,
    cacheWrite: usage.cacheCreationTokens ?? null,
    reasoning: usage.reasoningTokens ?? null
  }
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

function fingerprint(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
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
  const session = fingerprint(provider, sessionId)
  return {
    ...totals,
    at,
    key: fingerprint(provider, sessionId, id),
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
