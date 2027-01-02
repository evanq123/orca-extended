/** Use the launch catalog for every caller's model/effort validation so CLI and orchestration refusals agree. */

import type { AgentLaunchPreferences } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionLaunchCatalog
} from '../../agent-session/options/agent-session-option-catalog'
import { isExternalHarnessAgent } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-external'
import { isCursorCliVariant } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'
import { piModelOptionIdRefusal } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import { requiresLiveEffortOption } from '../../agent-session/options/model-catalog/agent-model-catalog-ownership'
import { launchAcceptsChoice } from '../../agent-session/options/launch/agent-session-option-launch-values'
import { isNumericEffort } from '../../agent-session/options/model-catalog/terminal-effort-range'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
import { isTerminalWrapperAgent } from './terminal-wrapper-launch'
import { codexModelIdRefusal } from '../../agent-session/options/model-catalog/codex-provider-model'
import type { AgentLaunchSurface } from '../contracts/agent-launch-surface'
import type { TuiAgent } from '../catalog/tui-agent'

export {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from './opencode-model-refusals'

type AgentLaunchModelPreferenceRefusal = {
  code: 'invalid_argument' | 'capability_unsupported'
  message: string
}

type AgentLaunchModelPreferenceCheck =
  | { preferences: Omit<AgentLaunchPreferences, 'listedEfforts'> | undefined }
  | { refusal: AgentLaunchModelPreferenceRefusal }

export function isStructuredOnlyWorkerLaunchPreferences(agent: TuiAgent): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  return Boolean(catalog?.supportsWorkerLaunchPreferences && !catalog.modelApply.launchArgs)
}

export function structuredOnlyModelLaunchRefusal(agent: TuiAgent): string {
  if (isTerminalWrapperAgent(agent)) {
    return `Agent ${agent} only supports --model and --effort in Chat mode unless its terminal wrapper advertises the requested flags on this host. Use Chat, configure the terminal wrapper, or omit the overrides.`
  }
  return `Agent ${agent} only supports --model and --effort in Chat mode. Switch ${agent} to Chat mode (or pass --surface chat), or omit --model.`
}

type LaunchRequest = {
  agent: TuiAgent
  /** OpenCode model choices need a fresh terminal on a supported execution host. */
  openCodeModelLaunchSupported?: boolean
  createsWorktree?: boolean
  surface?: AgentLaunchSurface
  /** The execution host will check the terminal executable after it settles the surface. */
  deferTerminalWrapperCheck?: boolean
  model?: string
  effort?: string
  serviceTier?: 'fast'
  thinking?: true
  /** Efforts the launching host lists for this model. Null means the listing timed out. */
  listedEfforts?: readonly string[] | null
}

export function checkAgentLaunchModelPreferences(
  args: LaunchRequest
): AgentLaunchModelPreferenceCheck {
  if (!args.model && !args.effort && !args.serviceTier && !args.thinking) {
    return { preferences: undefined }
  }
  const restriction = checkLaunchTarget(args)
  if (restriction) {
    return restriction
  }
  const catalog = getAgentSessionOptionLaunchCatalog(args.agent)
  if (!catalog?.supportsWorkerLaunchPreferences) {
    return refuse(
      'invalid_argument',
      `Agent ${args.agent} does not support launch-time model selection. Omit --model to run the model from its own config.`
    )
  }
  const structuredOnly = !catalog.modelApply.launchArgs
  if (
    catalog.numericEffortArgument &&
    isNumericEffort(args.effort) &&
    (args.surface === 'chat' || !args.model)
  ) {
    return refuse(
      'invalid_argument',
      'Exact effort requires a model and a new terminal. For Chat choose a named effort.'
    )
  }
  if (
    structuredOnly &&
    args.surface === 'terminal' &&
    !(args.deferTerminalWrapperCheck && isTerminalWrapperAgent(args.agent))
  ) {
    return refuse('invalid_argument', structuredOnlyModelLaunchRefusal(args.agent))
  }

  const modelIdRefusal = args.model
    ? args.agent === 'pi'
      ? piModelOptionIdRefusal(args.model)
      : args.agent === 'codex'
        ? codexModelIdRefusal(args.model)
        : undefined
    : undefined
  if (modelIdRefusal) {
    return refuse('invalid_argument', modelIdRefusal)
  }

  const selection = catalogPreferences(args, catalog)
  if ('refusal' in selection || structuredOnly || !selection.preferences) {
    return selection
  }
  const requested = selection.preferences
  const resolved = resolveAgentSessionOptionLaunch(
    args.agent,
    requested,
    [],
    false,
    [],
    undefined,
    undefined,
    args.listedEfforts ?? undefined
  )
  // OpenCode applies effort in the execution-host config overlay (2.x terminal) or ACP (chat), not CLI argv.
  if (
    Object.entries(requested).some(
      ([id, value]) =>
        !(args.agent === 'opencode' && id === 'effort') && resolved.appliedValues[id] !== value
    )
  ) {
    return refuse(
      'invalid_argument',
      `Agent ${args.agent} cannot apply the requested launch preferences.`
    )
  }
  return { preferences: requested }
}

function checkLaunchTarget(args: LaunchRequest) {
  if (args.effort === 'fast') {
    return refuse('invalid_argument', 'Use --fast for speed. --effort controls reasoning.')
  }
  if (isExternalHarnessAgent(args.agent) && args.serviceTier && !args.model) {
    return refuse(
      'invalid_argument',
      'Select a listed Fast-capable --model with --fast for this launcher.'
    )
  }
  if ((args.agent === 'opencode' || args.agent === 'opencode2') && !args.model) {
    return refuse('invalid_argument', 'OpenCode requires --model to select a variant.')
  }
  if (args.agent === 'opencode' && args.createsWorktree) {
    return refuse(
      'capability_unsupported',
      'OpenCode model selection requires an existing worktree. Use --worktree current or an existing worktree selector, or omit --model.'
    )
  }
  if (args.agent === 'opencode' && args.openCodeModelLaunchSupported !== true) {
    return refuse(
      'capability_unsupported',
      'OpenCode cannot apply a model choice on this execution host. Use a fresh local terminal in an existing workspace, or omit --model.'
    )
  }

  return undefined
}

function hasInvalidCursorBaseModel(args: LaunchRequest): boolean {
  if (args.agent !== 'cursor' || !(args.thinking || args.serviceTier || args.effort)) {
    return false
  }
  return !args.model || ['auto', 'default'].includes(args.model) || isCursorCliVariant(args.model)
}

function catalogPreferences(
  args: LaunchRequest,
  catalog: NonNullable<ReturnType<typeof getAgentSessionOptionLaunchCatalog>>
): AgentLaunchModelPreferenceCheck {
  const model = args.model ? findCatalogModel(catalog, args.model) : undefined
  const options = model?.options ?? catalog.unknownModelOptions ?? []
  const hasOption = (id: string) => options.some((option) => option.id === id)
  const tier = catalog.unknownModelOptions?.some((option) => option.id === 'serviceTier')
  if (args.serviceTier && !tier && !hasOption('fastMode')) {
    return refuse('invalid_argument', `Agent ${args.agent} does not support --fast for this model.`)
  }
  if (args.thinking && (!hasOption('thinking') || !args.model?.startsWith('claude-'))) {
    return refuse('invalid_argument', '--thinking requires a Cursor Claude base --model.')
  }
  if (hasInvalidCursorBaseModel(args)) {
    return refuse(
      'invalid_argument',
      'Cursor requires a base --model to compose effort, Fast or Thinking.'
    )
  }
  const listedEfforts = args.listedEfforts ?? undefined
  if (args.effort && !requiresLiveEffortOption(args.agent)) {
    const supported = listedEfforts ? ` Supported efforts: ${listedEfforts.join(', ')}.` : ''
    if ((args.agent === 'opencode' || args.agent === 'opencode2') && args.model?.includes('#')) {
      return refuse(
        'invalid_argument',
        'Cannot combine --effort with an OpenCode model that already includes a #variant.'
      )
    }
    const option =
      findCatalogOption(model, 'effort') ??
      (!model
        ? catalog.unknownModelOptions?.find((candidate) => candidate.id === 'effort')
        : undefined)
    const accepted = option
      ? launchAcceptsChoice(catalog, model, option, args.effort, listedEfforts)
      : !model && catalog.unknownModelLaunchOnlyEfforts?.includes(args.effort) === true
    if (!accepted) {
      return refuse(
        'invalid_argument',
        // Older remote retries recognize “requested launch preferences” as a pre-launch refusal.
        args.listedEfforts === null
          ? `Timed out checking the requested launch preferences for ${args.agent} model ${args.model ?? '(configured)'} (effort ${args.effort}). The model list did not finish loading.`
          : `Agent ${args.agent} model ${args.model ?? '(configured)'} does not support effort ${args.effort}.${supported}`
      )
    }
  }

  const requested: AgentLaunchPreferences = {
    ...(args.model ? { model: args.model } : {}),
    ...(args.effort ? { effort: args.effort } : {}),
    ...(args.serviceTier && tier ? { serviceTier: args.serviceTier } : {}),
    ...(args.serviceTier && !tier ? { fastMode: true } : {}),
    ...(args.thinking ? { thinking: true } : {})
  }
  return { preferences: requested }
}

function refuse(
  code: AgentLaunchModelPreferenceRefusal['code'],
  message: string
): AgentLaunchModelPreferenceCheck {
  return { refusal: { code, message } }
}
