import { runProcess } from '@orca/process-host'
import {
  getTuiAgentLaunchCommand,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import {
  checkAgentLaunchModelPreferences,
  structuredOnlyModelLaunchRefusal
} from '#shared/agent-launch/choices/agent-launch-model-preferences'
import {
  isTerminalWrapperAgent,
  needsTerminalWrapperCheck,
  terminalWrapperFor,
  verifiedTerminalWrapper,
  type TerminalWrapperAgent,
  type TerminalWrapperLaunch
} from '#shared/agent-launch/choices/terminal-wrapper-launch'
import { resolveTuiAgentLaunchEnv } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { structuredAgentCommandPlan } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { EXTERNAL_MODEL_LIST_ARGS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-external'
import { parseTerminalLaunchCapabilities } from '#shared/agent-session/options/catalog-providers/external-model-list'
import type { AgentStartupSettings } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { externalCatalogEnabled } from '../runtime/agent-session/model-catalog/structured-agent-model-catalog-discovery'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { RuntimeRepoSelector } from '../runtime/workspaces/catalog/runtime-repo-selector'

type Target = { worktree?: string; repo?: RuntimeRepoSelector; cwd?: string }

async function probeWrapper(
  settings: AgentStartupSettings,
  agent: TerminalWrapperAgent,
  selection: { model?: string; effort?: string }
): Promise<TerminalWrapperLaunch | undefined> {
  const command =
    settings.agentCmdOverrides?.[agent] ||
    getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[agent], process.platform)
  const plan = structuredAgentCommandPlan(command, process.platform)
  if (!plan) {
    return undefined
  }
  // Only remove known TUI arguments. Probing a launcher without its subcommand can name another program.
  const prefix = plan.prefixArgs
  const commands = agent === 'dsh' ? ['dsh'] : ['opencode', 'opencode2']
  const dispatch = commands.includes(prefix[0]) ? prefix.slice(0, 1) : []
  const trailing = prefix.slice(dispatch.length)
  const allowed = agent === 'dsh' ? [[], ['.'], ['tui'], ['tui', '.']] : [[], ['--standalone']]
  if (
    !allowed.some(
      (args) => args.length === trailing.length && args.every((arg, i) => arg === trailing[i])
    )
  ) {
    return undefined
  }
  const env = { ...process.env, ...resolveTuiAgentLaunchEnv(agent, settings, process.platform) }
  const executable = await resolveCommandOnLocalPath(plan.program, { env })
  if (!executable || isWslUncPath(executable)) {
    return undefined
  }
  const result = await runProcess({
    program: executable,
    args: [...dispatch, ...EXTERNAL_MODEL_LIST_ARGS],
    env,
    timeoutMs: 5000,
    maxOutputBytes: 2 * 1024 * 1024,
    killOnOutputLimit: true
  })
  const flags =
    result.code === 0 && !result.timedOut && !result.outputTruncated
      ? parseTerminalLaunchCapabilities(result.stdout)
      : null
  if (!flags || (selection.model && !flags.model) || (selection.effort && !flags.effort)) {
    return undefined
  }
  return { agent, command, executable, prefix, ...selection }
}

type Selection = Readonly<Record<string, unknown>> | undefined

/** Recheck the actual PTY route even when a worker was admitted before workspace creation. */
export async function verifyTerminalWrapper(
  agent: string | undefined,
  options: Selection,
  nativeSettings: () =>
    | AgentStartupSettings
    | undefined
    | Promise<AgentStartupSettings | undefined>,
  preferences: Selection = options
): Promise<TerminalWrapperLaunch | undefined> {
  if (!isTerminalWrapperAgent(agent) || !needsTerminalWrapperCheck(agent, options)) {
    return undefined
  }
  const model = typeof options?.model === 'string' ? options.model.trim() || undefined : undefined
  const effort =
    typeof options?.effort === 'string' ? options.effort.trim() || undefined : undefined
  const checked = checkAgentLaunchModelPreferences({ agent, model, effort })
  if ('refusal' in checked) {
    throw new OrchestrationError(checked.refusal.code, checked.refusal.message)
  }
  if (externalCatalogEnabled(agent)) {
    const settings = await nativeSettings()
    if (settings) {
      const approval = terminalWrapperFor(preferences)
      if (approval?.agent === agent && approval.model === model && approval.effort === effort) {
        return approval
      }
      const verified = await probeWrapper(settings, agent, { model, effort }).catch(() => undefined)
      if (verified) {
        return verified
      }
    }
  }
  throw new OrchestrationError('capability_unsupported', structuredOnlyModelLaunchRefusal(agent), {
    effectsApplied: false
  })
}

export async function admitTerminalWrapper<T extends Selection>(
  runtime: OrcaRuntimeService,
  agent: string | undefined,
  options: T,
  target: Target
): Promise<T> {
  if (!isTerminalWrapperAgent(agent)) {
    return options
  }
  const verified = await verifyTerminalWrapper(agent, options, async () => {
    if (
      (!target.worktree && !target.repo) ||
      (target.cwd && isWslUncPath(target.cwd)) ||
      !(await runtime.parts.workers.startsOrchestrationAgentOnNativeHost(agent, target))
    ) {
      return undefined
    }
    return runtime.parts.host.requireStore().getSettings()
  })
  return verified ? { ...options, [verifiedTerminalWrapper]: verified } : options
}
