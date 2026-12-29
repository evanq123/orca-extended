import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AcpLaunchSpec } from './acp-launch-contract'

export type AcpLaunchArgsInput = {
  fullAccess: boolean
  pluginDirs: readonly string[]
  additionalDirs?: readonly string[]
  model?: string
  fastMode?: boolean
  effort?: string
}

export function acpSessionLaunchArgs(
  spec: AcpLaunchSpec,
  record: Pick<AgentSessionRecord, 'providerHandleChain' | 'options'>,
  input: Pick<AcpLaunchArgsInput, 'fullAccess' | 'pluginDirs' | 'additionalDirs'>,
  prefix: readonly string[],
  ...trailing: (readonly string[] | undefined)[]
) {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  // Resumes restore their own model unless the wrapper must check Fast against that exact model.
  const fastMode = spec.launchesWithFastMode && record.options?.fastMode === 'true'
  const model = spec.launchesWithModel && (!head || fastMode) ? record.options?.model : undefined
  const args = spec.args({ ...input, model, fastMode, effort: record.options?.effort })
  const { model: intendedModel, effort } = record.options ?? {}
  return {
    args: [...prefix, ...args, ...trailing.flatMap((group) => group ?? [])],
    ...(model ? { launchModel: model } : {}),
    ...(intendedModel || effort ? { intendedOptions: { model: intendedModel, effort } } : {})
  }
}
