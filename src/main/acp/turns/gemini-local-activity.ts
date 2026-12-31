import { createHash } from 'node:crypto'
import type { SessionUpdate, Usage } from '../generated/acp-protocol.generated'
import { trackingRevision, observeUsage } from '../../agent-usage/plugin-budgets'

export function observeApiChat(
  sessionId: string,
  model: () => string | undefined = () => undefined
) {
  let meter:
    | { id: string; revision: number; chars: number; steps: { used: number; chars: number }[] }
    | undefined
  function record(id: string, at: number, usage?: Usage | null) {
    const turn = meter
    meter = undefined
    if (!turn || turn.id !== id || turn.revision !== trackingRevision('gemini')) {
      return
    }
    observeUsage('gemini', {
      id: createHash('sha256')
        .update(JSON.stringify([sessionId, id]))
        .digest('hex'),
      at,
      model: (model() ?? '').slice(0, 512),
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      cachedReadTokens: usage?.cachedReadTokens ?? undefined,
      thoughtTokens: usage?.thoughtTokens ?? undefined,
      totalTokens: usage?.totalTokens,
      steps: turn.chars || turn.steps.length > 128 ? undefined : turn.steps
    })
  }
  record.update = (id: string, update: SessionUpdate) => {
    const revision = trackingRevision('gemini')
    if (revision === undefined) {
      meter = undefined
      return
    }
    if (meter?.id !== id) {
      meter = { id, revision, chars: 0, steps: [] }
    }
    if (
      (update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk') &&
      update.content.type === 'text'
    ) {
      meter.chars += update.content.text.length
    } else if (
      update.sessionUpdate === 'usage_update' &&
      meter.chars > 0 &&
      meter.steps.length <= 128
    ) {
      meter.steps.push({ used: update.used, chars: meter.chars })
      meter.chars = 0
    }
  }
  return record
}
