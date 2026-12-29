import { isExternalHarnessAgent } from '../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-external'
import { finishedListingIds } from '../../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'

/** External launchers opt in per model. Never infer speed support from their native counterparts. */
export async function assertExternalFastMode(
  runtime: Pick<OrcaRuntimeService, 'modelCatalogWorkspaceFolder' | 'structuredAgentModelCatalog'>,
  agent: string | undefined,
  options: Readonly<Record<string, unknown>> | undefined,
  workspace?: string
): Promise<void> {
  if (
    !agent ||
    !isExternalHarnessAgent(agent) ||
    (options?.fastMode !== true && options?.fastMode !== 'true')
  ) {
    return
  }
  const workspacePath = workspace
    ? await runtime.modelCatalogWorkspaceFolder.resolve(workspace)
    : undefined
  if (workspacePath === null) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Check --fast on the Orca server that runs this workspace.'
    )
  }
  const service = await runtime.structuredAgentModelCatalog()
  const catalog = await service?.read({
    agent,
    ...(workspacePath ? { workspacePath } : {}),
    waitForListing: true,
    progress: false
  })
  if (
    !catalog ||
    catalog.origin === 'unknown' ||
    catalog.waitExpired ||
    catalog.fastModeSupport?.supported === false ||
    !finishedListingIds(catalog) ||
    catalog.models.find((row) => row.id === options.model)?.supportsFastMode !== true
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Use --model with a Fast-capable model listed by ${agent} --orca-models-json, or omit --fast.`
    )
  }
}
