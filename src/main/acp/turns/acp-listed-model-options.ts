import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

/** An unlisted CLI model id becomes the listed model it names; explicit effort and Fast still
 *  win. An id naming none is sent as is, so the agent refuses it. */
export function withListedModel(
  session: AcpStructuredSession,
  options: AgentSessionExecutionOptions
): AgentSessionExecutionOptions {
  const { model, ...rest } = options
  const { chatModelIds, unlistedChatModel } = session.spec.dialect
  // A model this session already applied is listed.
  if (!unlistedChatModel || !model || session.options.appliedInput.get('model') === model) {
    return options
  }
  const { models } = session.options.read()
  const listed = models.map((entry) => entry.id)
  if (listed.includes(chatModelIds?.get(model) ?? model)) {
    return options
  }
  const named = unlistedChatModel?.(model, models)
  if (named) {
    return {
      ...rest,
      model: named.model,
      thinking: rest.thinking ?? named.thinking,
      effort: rest.effort ?? named.effort,
      fastMode: rest.fastMode ?? named.fastMode
    }
  }
  return options
}

/** The running model's own spelling of an effort it lists under another name. */
export function offeredEffort(session: AcpStructuredSession, effort: string | undefined) {
  const alias = effort && session.spec.dialect.chatEffortIds?.get(effort)
  return alias && !session.options.offersEffort(effort) && session.options.offersEffort(alias)
    ? alias
    : effort
}
