import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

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
export function grokTotals(value: unknown, model: string | null) {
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

export function acpHistoryFingerprint(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
