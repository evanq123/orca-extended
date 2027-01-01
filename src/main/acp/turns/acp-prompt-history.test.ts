import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { PromptResponseSchema } from '../generated/acp-protocol.generated'
import { acpPromptHistoryEvent } from './acp-prompt-history'

const prompt = { sessionId: 's1', id: 'message-1', at: 100, cwd: '/work/project' }

function finalReply(fixture: string) {
  const lines = readFileSync(join(__dirname, '../fixtures', fixture), 'utf8')
    .trim()
    .split('\n')
  return PromptResponseSchema.parse(JSON.parse(lines.at(-1)!).message.result)
}

it('uses Grok’s complete prompt totals once across reattachment, including delegated work', () => {
  const reply = finalReply('s7-subagent-background.jsonl')
  const event = acpPromptHistoryEvent('grok', reply, prompt)
  expect(event).toMatchObject({
    model: 'grok-4.7-build',
    input: 93445,
    cached: 47488,
    output: 618,
    reasoning: 447,
    costUsd: null,
    account: null,
    project: 'project'
  })
  const replay = acpPromptHistoryEvent('grok', reply, { ...prompt, at: 300 })
  expect(replay?.key).toBe(event?.key)
  const next = acpPromptHistoryEvent('grok', reply, { ...prompt, id: 'message-2' })
  expect(next?.key).not.toBe(event?.key)
  expect(acpPromptHistoryEvent('grok', finalReply('s4-resume.jsonl'), prompt)).toMatchObject({
    input: 34621,
    output: 36,
    cached: 34432
  })
  const context = {
    stopReason: 'end_turn' as const,
    _meta: { totalTokens: 55, inputTokens: 50, outputTokens: 5 }
  }
  expect(acpPromptHistoryEvent('grok', context, prompt)).toBeUndefined()
  const usage = {
    inputTokens: 50,
    outputTokens: 5,
    modelUsage: {
      one: { inputTokens: 30, outputTokens: 2 },
      two: { inputTokens: 20, outputTokens: 3 }
    }
  }
  const mixed = (extra: object) =>
    acpPromptHistoryEvent(
      'grok',
      {
        ...reply,
        _meta: { modelId: 'one', usage: { ...usage, ...extra } }
      },
      prompt
    )
  expect(mixed({})).toMatchObject({ input: 50, output: 5, model: null })
  expect(mixed({ usageIsIncomplete: true })).toBeUndefined()
  expect(mixed({ cachedReadTokens: -1 })).toBeUndefined()
  expect(mixed({ reasoningTokens: 1.5 })).toBeUndefined()
  expect(mixed({ inputTokens: Number.MAX_SAFE_INTEGER })).toBeUndefined()
})

it('reconciles Antigravity cache and thought counters against the reported prompt total', () => {
  const reply = finalReply('antigravity-v1.5.9-empty-output-retries.jsonl')
  expect(acpPromptHistoryEvent('antigravity', reply, prompt)).toMatchObject({
    input: 30,
    output: 5
  })
  const usage = { cachedReadTokens: 15, cachedWriteTokens: 2, thoughtTokens: 3 }
  const read = (inputTokens: number, outputTokens: number) =>
    acpPromptHistoryEvent(
      'antigravity',
      {
        ...reply,
        usage: { ...usage, inputTokens, outputTokens, totalTokens: 35 }
      },
      prompt
    )
  const expected = { input: 30, output: 5, cached: 15, cacheWrite: 2, reasoning: 3 }
  expect(read(13, 2)).toMatchObject(expected)
  expect(read(30, 2)).toMatchObject(expected)
  expect(read(30, 5)).toMatchObject(expected)
  expect(read(31, 2)).toBeUndefined()
})
