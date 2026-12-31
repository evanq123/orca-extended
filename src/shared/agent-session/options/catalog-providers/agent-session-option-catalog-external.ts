import { EFFORT_LABELS, formatEffortLabel, parseExternalCatalogModels } from './external-model-list'
import { DSH_LAUNCH_OPTION_CATALOG } from './agent-session-option-catalog-dsh'
import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import {
  OPENCODE2_LAUNCH_OPTION_CATALOG,
  OPENCODE_LAUNCH_OPTION_CATALOG
} from './agent-session-option-catalog-opencode'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from './agent-session-option-catalog-types'

// Only these wrappers use the ACP launcher and can opt into Fast mode.
export type ExternalHarnessAgent = 'openclaude' | 'opencodex'
type ExternalCatalogHarness = ExternalHarnessAgent | 'openmuse'

export const EXTERNAL_MODEL_LIST_ARGS = ['--orca-models-json'] as const

export { parseExternalCatalogModels } from './external-model-list'

export function isExternalHarnessAgent(agent: string): agent is ExternalHarnessAgent {
  return agent === 'openclaude' || agent === 'opencodex'
}

export function isExternalCatalogHarness(agent: string): agent is ExternalCatalogHarness {
  return agent === 'openmuse' || isExternalHarnessAgent(agent)
}

export function createExternalHarnessEffortOption(
  agent: ExternalCatalogHarness,
  effortLevelIds: readonly string[],
  defaultEffort?: string
): CatalogOption {
  const choices = effortLevelIds.map((value) => ({ value, label: formatEffortLabel(value) }))
  const defaultValue =
    defaultEffort && choices.some((choice) => choice.value === defaultEffort)
      ? defaultEffort
      : (choices[0]?.value ?? '')
  return {
    id: 'effort',
    label: agent === 'openclaude' ? 'Effort' : 'Reasoning effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices,
      defaultValue,
      ...(defaultValue ? { defaultIsCliDefault: true as const } : {})
    },
    apply: externalEffortApply(agent)
  }
}

function externalEffortApply(agent: ExternalCatalogHarness): CatalogOption['apply'] {
  if (agent === 'opencodex') {
    return {
      ...agentChoiceCliApply(
        agent,
        [
          {
            kind: 'config',
            names: ['-c', '--config'],
            key: 'model_reasoning_effort',
            lift: 'codex-bare-string'
          }
        ],
        '-c'
      ),
      midSession: { kind: 'agent-picker', command: '/model' }
    }
  }
  const command = agent === 'openclaude' ? '/router effort' : '/effort'
  return {
    ...agentChoiceCliApply(
      agent,
      [{ kind: 'value', names: ['--effort'], lift: 'separate-and-long-equals' }],
      '--effort'
    ),
    midSession: { kind: 'command', build: (value) => `${command} ${String(value)}` }
  }
}

export function createExternalHarnessCatalogOptions(args: {
  agent: ExternalCatalogHarness
  effortLevelIds: readonly string[]
  defaultEffort?: string
  supportsFastMode?: boolean
}): CatalogOption[] {
  return [
    ...(args.effortLevelIds.length
      ? [createExternalHarnessEffortOption(args.agent, args.effortLevelIds, args.defaultEffort)]
      : []),
    ...(isExternalHarnessAgent(args.agent) && args.supportsFastMode ? [EXTERNAL_FAST] : [])
  ]
}

function parseExternalHarnessCatalogModels(
  agent: ExternalCatalogHarness,
  stdout: string
): CatalogModel[] {
  return parseExternalCatalogModels(stdout).map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.description ? { description: model.description } : {}),
    ...(model.isDefault ? { isDefault: true } : {}),
    ...(model.contextWindowTokens ? { contextWindowTokens: model.contextWindowTokens } : {}),
    ...(model.defaultThinkingLevel ? { declaredDefaultEffort: model.defaultThinkingLevel } : {}),
    options: createExternalHarnessCatalogOptions({
      agent,
      effortLevelIds: model.thinkingLevels?.map(({ id }) => id) ?? [],
      defaultEffort: model.defaultThinkingLevel,
      supportsFastMode: model.supportsFastMode
    })
  }))
}

const ALL_EXTERNAL_EFFORTS = Object.keys(EFFORT_LABELS).filter(
  (value) => value !== 'off' && value !== 'default'
)

const OPENMUSE_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

const EXTERNAL_FAST: CatalogOption = {
  id: 'fastMode',
  label: 'Fast mode',
  category: 'mode',
  kind: { type: 'boolean', defaultValue: false },
  apply: { launchArgs: (value) => (value === true ? ['--fast'] : []) }
}

function externalCliCatalog(
  agent: ExternalCatalogHarness,
  modelApply: AgentSessionOptionCatalog['modelApply']
): AgentSessionOptionCatalog {
  return {
    supportsWorkerLaunchPreferences: true,
    numericEffortArgument: agent !== 'opencodex',
    discoveredModelsAreAuthoritative: true,
    hostListingNamesConfiguredModel: true,
    models: [],
    modelApply,
    unknownModelOptions: createExternalHarnessCatalogOptions({
      agent,
      effortLevelIds: agent === 'openmuse' ? OPENMUSE_EFFORTS : ALL_EXTERNAL_EFFORTS,
      defaultEffort: 'high',
      supportsFastMode: true
    }),
    listModels: {
      command: `${agent} ${EXTERNAL_MODEL_LIST_ARGS.join(' ')}`,
      parse: (stdout) => parseExternalHarnessCatalogModels(agent, stdout)
    }
  }
}

export const OPENCLAUDE_SESSION_OPTION_CATALOG = externalCliCatalog('openclaude', {
  ...agentChoiceCliApply(
    'openclaude',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  midSession: {
    kind: 'command',
    build: (value) => `/router ${String(value)}`,
    pickerCommand: '/model'
  }
})

export const OPENCODEX_SESSION_OPTION_CATALOG = externalCliCatalog('opencodex', {
  ...agentChoiceCliApply(
    'opencodex',
    [
      { kind: 'value', names: ['--model', '-m'], lift: 'separate-and-long-equals' },
      { kind: 'config', names: ['-c', '--config'], key: 'model', lift: 'codex-bare-string' }
    ],
    '--model'
  ),
  midSession: { kind: 'agent-picker', command: '/model' }
})

export const OPENMUSE_SESSION_OPTION_CATALOG = externalCliCatalog(
  'openmuse',
  agentChoiceCliApply(
    'openmuse',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  )
)

const externalAcpAgents = ['opencode', 'opencode2', 'qwen-code', 'hermes', 'dsh'] as const
type ExternalAcpAgent = (typeof externalAcpAgents)[number] | 'mistral-vibe'

export function isExternalAcpAgent(agent: string): agent is ExternalAcpAgent {
  return agent === 'mistral-vibe' || externalAcpAgents.some((id) => agent === id)
}

const EXTERNAL_ACP_UNKNOWN_EFFORTS: Record<
  Exclude<ExternalAcpAgent, 'opencode' | 'opencode2' | 'dsh'>,
  readonly string[]
> = {
  'qwen-code': ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  hermes: ALL_EXTERNAL_EFFORTS,
  'mistral-vibe': ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
}

export function externalLaunchCatalog(agent: ExternalAcpAgent): AgentSessionOptionCatalog {
  // An optional wrapper listing does not change OpenCode's native overlay and ACP launch routes.
  if (agent === 'opencode') {
    return OPENCODE_LAUNCH_OPTION_CATALOG
  }
  if (agent === 'dsh') {
    return DSH_LAUNCH_OPTION_CATALOG
  }
  if (agent === 'opencode2') {
    return OPENCODE2_LAUNCH_OPTION_CATALOG
  }
  const efforts = EXTERNAL_ACP_UNKNOWN_EFFORTS[agent]
  const effortFlag = agent === 'mistral-vibe' ? '--thinking' : '--effort'
  const effortApply = agentChoiceCliApply(
    agent,
    [{ kind: 'value', names: [effortFlag], lift: 'separate-and-long-equals' }],
    effortFlag
  )
  return {
    supportsWorkerLaunchPreferences: true,
    numericEffortArgument: effortFlag === '--effort',
    discoveredModelsAreAuthoritative: true,
    models: [],
    modelApply: agentChoiceCliApply(
      agent,
      [{ kind: 'value', names: ['--model', '-m'], lift: 'separate-and-long-equals' }],
      '--model'
    ),
    unknownModelOptions: [
      {
        id: 'effort',
        label: 'Reasoning effort',
        category: 'thought_level',
        kind: {
          type: 'select',
          choices: efforts.map((value) => ({ value, label: formatEffortLabel(value) })),
          defaultValue: ''
        },
        apply: effortApply
      }
    ]
  }
}

const OFF_THINKING_WIRE_EFFORTS: Record<string, string> = { none: 'off', thinking: 'high' }

// Keep native ACP identifiers for model switches while displaying external catalog effort labels.
export function externalAcpModels(
  agent: ExternalCatalogHarness | ExternalAcpAgent,
  stdout: string
): AgentSessionModelOption[] {
  const wireEffort = (id: string) =>
    agent === 'dsh' || agent === 'mistral-vibe'
      ? (OFF_THINKING_WIRE_EFFORTS[id] ?? id)
      : agent === 'qwen-code' && id === 'thinking'
        ? 'default'
        : id
  return parseExternalCatalogModels(stdout).map((model) => {
    const levels = model.thinkingLevels ?? []
    const efforts = levels
      .map(({ id, label }) => ({ value: wireEffort(id), label }))
      .filter(
        (effort, index, all) => all.findIndex((other) => other.value === effort.value) === index
      )
    return {
      id: model.id,
      label: model.label,
      ...(model.contextWindowTokens ? { contextWindowTokens: model.contextWindowTokens } : {}),
      description: model.description,
      isDefault: !!model.isDefault,
      ...(model.terminalEffortRange ? { terminalEffortRange: model.terminalEffortRange } : {}),
      ...(isExternalHarnessAgent(agent) && model.supportsFastMode
        ? { supportsFastMode: true }
        : {}),
      efforts,
      ...(model.defaultThinkingLevel && levels.some(({ id }) => id === model.defaultThinkingLevel)
        ? { defaultEffort: wireEffort(model.defaultThinkingLevel) }
        : {})
    }
  })
}
