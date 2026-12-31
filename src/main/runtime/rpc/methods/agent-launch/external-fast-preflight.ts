import { isExternalHarnessAgent } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-external'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { needsExactEffortCheck } from '../../../../agent-launch/terminal-wrapper-preflight'
import {
  allowsExactEffort,
  readTerminalEffortRange
} from '#shared/agent-session/options/model-catalog/terminal-effort-range'
import { finishedListingIds } from '#shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'

/** External launchers opt in per model. Native counterparts cannot vouch for them. */
export async function assertExternalFastMode(
  runtime: Pick<OrcaRuntimeService, 'parts'>,
  agent: string | undefined,
  options: Readonly<Record<string, unknown>> | undefined,
  workspace?: string,
  terminal = false
): Promise<void> {
  if (!agent || !options || !isTuiAgent(agent)) {
    return
  }
  const exact = needsExactEffortCheck(agent, options)
  const fast =
    isExternalHarnessAgent(agent) && (options.fastMode === true || options.fastMode === 'true')
  if (!fast && !exact) {
    return
  }
  if (exact && (!terminal || !options.model)) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Exact effort requires a specific model and a new terminal. Use a named effort for Chat.'
    )
  }
  const workspacePath = workspace
    ? await runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(workspace)
    : undefined
  if (workspacePath === null) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Check launch options on the Orca server that runs this workspace.'
    )
  }
  const service = await runtime.parts.chatHost.structuredAgentModelCatalog()
  const catalog = await service?.read({
    agent,
    ...(workspacePath ? { workspacePath } : {}),
    waitForListing: true,
    progress: false
  })
  const listed =
    catalog && catalog.origin !== 'unknown' && !catalog.waitExpired && finishedListingIds(catalog)
      ? catalog.models.find((row) => row.id === options.model)
      : undefined
  const range = exact && readTerminalEffortRange(listed?.terminalEffortRange)
  if (exact && (!range || !allowsExactEffort(range, Number(options.effort)))) {
    throw new OrchestrationError(
      'capability_unsupported',
      'The terminal launcher did not advertise this exact effort for the selected model. Choose a listed preset.'
    )
  }
  if (
    fast &&
    (listed?.supportsFastMode !== true ||
      (catalog?.origin !== 'unknown' && catalog?.fastModeSupport?.supported === false))
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Use --model with a Fast-capable model listed by ${agent} --orca-models-json, or omit --fast.`
    )
  }
}
