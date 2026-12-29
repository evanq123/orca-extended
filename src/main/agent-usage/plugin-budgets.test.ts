import { expect, it } from 'vitest'
import { observeApiChat } from '../acp/turns/gemini-local-activity'
import {
  budgetSnapshots,
  clearPluginBudgets,
  invalidateActivitySource,
  publishBudget,
  readActivity
} from './plugin-budgets'

it('isolates metering across plugins, revocation and account changes without revealing conversation content', () => {
  const publish = (owner: string) => publishBudget(owner, { provider: 'gemini', status: 'waiting' })
  const read = (owner: string) => readActivity(owner, 'gemini', 0)
  const record = observeApiChat('private-session', () => 'demo')
  const start = (id: string) =>
    record.update(id, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'private-content' }
    })
  expect(publish('example.a')).toBe(true)
  expect(publish('example.b')).toBe(false)
  start('unobserved')
  record('unobserved', 1)
  expect(read('example.a')?.events).toEqual([])
  start('private-turn')
  record('private-turn', 2, { inputTokens: 11, outputTokens: 1, totalTokens: 12 })
  expect(read('example.b')).toBeNull()
  expect(read('example.a')?.events).toEqual([
    {
      at: 2,
      model: 'demo',
      id: expect.stringMatching(/^[0-9a-f]{64}$/),
      inputTokens: 11,
      outputTokens: 1,
      totalTokens: 12
    }
  ])
  start('in-flight')
  clearPluginBudgets('example.a')
  expect(budgetSnapshots()).toEqual([])
  expect(publish('example.b')).toBe(true)
  const before = read('example.b')
  record('in-flight', 3)
  expect(read('example.b')?.events).toEqual([])
  start('old-account')
  invalidateActivitySource()
  expect(read('example.b')?.revision).not.toBe(before?.revision)
  record('old-account', 4)
  expect(read('example.b')?.events).toEqual([])
  clearPluginBudgets('example.b')
})
