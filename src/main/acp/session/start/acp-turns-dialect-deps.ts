import { observeApiChat } from '../../turns/gemini-local-activity'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionSteering } from '../../acp-dialects/acp-steering-dialect'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect, how its turns compact (a slash command, or the spec's own side channel) and
 *  what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  steering: AcpSessionSteering | undefined,
  now: () => number,
  dataDirectory: string
): Pick<
  AcpStructuredTurnsDeps,
  | 'recordApiTurn'
  | 'observePromptUsage'
  | 'dialect'
  | 'steering'
  | 'steeringUnconfirmed'
  | 'compactCommand'
  | 'compactSession'
  | 'onPromptsDone'
  | 'onQueueBoundary'
> {
  const { spec } = launch
  const { agent } = spec
  const compactSession = spec.compactSession
  return {
    observePromptUsage: promptUsageObserver(agent, child, sessionId, dataDirectory, now),
    recordApiTurn:
      spec.agent === 'antigravity' && launch.antigravityChatAuth?.method === 'gemini-api-key'
        ? observeApiChat(sessionId, () => child.options.concreteModelId())
        : undefined,
    dialect: spec.dialect,
    steering: steering && { sessionId, protocol: steering },
    steeringUnconfirmed: spec.dialect.sessionSteering && 'probe' in spec.dialect.sessionSteering,
    compactCommand: spec.dialect.compactCommand,
    onPromptsDone: () => {
      if (child.lane) {
        askAcpContextReport(child, child.lane, now)
      }
    },
    onQueueBoundary: () => {
      if (!child.ended && child.journalClosed === null) {
        child.events?.publish({ queueOnly: true })
      }
    },
    ...(compactSession
      ? {
          compactSession: (signal) =>
            compactSession({
              launch: {
                command: launch.command,
                prefixArgs: launch.prefixArgs,
                ...acpProcessEnvironment(launch)
              },
              cwd: child.cwd,
              sessionId,
              signal
            })
        }
      : {})
  }
}

function promptUsageObserver(
  agent: string,
  child: AcpStructuredChild,
  sessionId: string,
  dataDirectory: string,
  now: () => number
): AcpStructuredTurnsDeps['observePromptUsage'] {
  if (!dataDirectory || (agent !== 'antigravity' && agent !== 'grok')) {
    return
  }
  return (id, adopted) => {
    const model = adopted ? undefined : child.options.concreteModelId()
    return async (result) => {
      if (!result.usage && !(agent === 'grok' && result._meta?.usage)) {
        return
      }
      const at = now()
      const { acpPromptHistoryEvent } = await import('../../turns/acp-prompt-history')
      const event = acpPromptHistoryEvent(agent, result, {
        at,
        id,
        sessionId,
        model,
        cwd: child.cwd,
        accountId: child.managedAccountId
      })
      if (event) {
        const { recordAcpHistory } = await import('../../../usage/scan-worker/acp-observation')
        recordAcpHistory(agent, event, dataDirectory)
      }
    }
  }
}
