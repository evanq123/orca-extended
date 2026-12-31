// Accept rename retries now; status stream reports the resulting name or failure.

import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { RegenerateNameParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_REGENERATE_NAME_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentSession.regenerateName',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RegenerateNameParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.regenerateName']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return {
        accepted: host.mutations.regenerateConversationName(params.sessionId, params.conversation)
      }
    }
  })
]
