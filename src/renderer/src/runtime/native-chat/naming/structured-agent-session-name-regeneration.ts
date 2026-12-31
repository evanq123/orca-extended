import { STRUCTURED_AGENT_SESSION_NAME_FROM_CONVERSATION_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Asks the owning host to name the chat again; the status feed carries the outcome. */
export async function regenerateStructuredAgentSessionName(
  target: RuntimeClientTarget,
  sessionId: string,
  conversation = false
): Promise<boolean> {
  try {
    if (
      conversation &&
      !(await structuredAgentSessionHostSupports(
        target,
        STRUCTURED_AGENT_SESSION_NAME_FROM_CONVERSATION_CAPABILITY
      ))
    ) {
      return false
    }
    const result = await callRuntimeRpc(target, 'agentSession.regenerateName', {
      sessionId,
      ...(conversation ? { conversation: true as const } : {})
    })
    return result.accepted
  } catch (error) {
    console.warn('[structured-session-naming] regenerate failed', error)
    return false
  }
}
