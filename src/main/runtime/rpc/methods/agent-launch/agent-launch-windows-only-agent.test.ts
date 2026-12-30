import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentLaunch } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import { toAgentLaunchPreferences } from '#shared/agent-launch/choices/agent-launch-preferences'
import { tokenizeStartupCommand } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { toAgentSessionOptions } from '../../../session-construction/agent-session/agent-session-launch-options'
import { buildWorktreeStartupForAgent } from '../../../workspaces/startup/runtime-worktree-agent-startup'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'
import { assertTerminalLaunchAdmissible } from '../../../../agent-launch/agent-launch-surface-factories'
import {
  trackTerminalSpawnDispatch,
  trackWorktreeCreateRefusal
} from '../../../../agent-launch/agent-launch-not-started'
import type { RuntimeManagedWorktreeCreateArgs } from '../../../workspaces/creation/runtime-managed-worktree-create-types'
import { WslHostWindowsOnlyAgentError } from '../../../terminal/launch/wsl-host-agent-terminal-launch'
import { mapDispatcherError } from '../../responses/dispatcher-error-response'
import { mapRuntimeError } from '../../responses/rpc-response'
import type { HostLaunchContext } from './agent-launch-host-context'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from './agent-launch-execution-outcome'
import type { RpcFailure } from '../../core'
import {
  agentLaunchFailureMessage,
  launchFailureWithoutEffectsCode
} from './agent-launch-failure-code'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'

function contextOf<T>(runtime: T): HostLaunchContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch refused before its spawn reads only the runtime each test gives.
  return { runtime } as unknown as HostLaunchContext
}

it('answers a launch into a workspace refused for a Windows-only agent with its reason', async () => {
  const runtime = {
    parts: {
      tabs: { callerTabLists: { holderOf: async () => null } },
      launches: {
        createTerminal: async () => {
          throw new WslHostWindowsOnlyAgentError('claude is installed only on Windows')
        }
      }
    }
  }
  const context = contextOf(runtime)
  const spawn = trackTerminalSpawnDispatch()
  const surfaces = agentLaunchSurfaceFactory(context, undefined, undefined, false, spawn)
  const refused = await surfaces
    .createTerminalAgent({ worktreeId: 'repo::/home/dev/app', agent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(refused, 'existing', spawn)
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(refused, code), context)

  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'claude is installed only on Windows' }
  })
})

const badBase = { code: 'runtime_error', message: 'fatal: invalid reference: orign/main' }

it.each<
  [
    string,
    ('onUnregisteredCheckoutLeft' | 'onUnregisteredBranchLeft' | 'onWorkspaceCreated')[],
    Partial<RpcFailure['error']>
  ]
>([
  ['nothing exists', [], { ...badBase, data: { effectsApplied: false } }],
  [
    'a checkout was left behind',
    ['onUnregisteredCheckoutLeft'],
    { message: 'agent_session_operation_unknown' }
  ],
  [
    'only a branch was left behind',
    ['onUnregisteredBranchLeft'],
    { message: 'agent_session_operation_unknown' }
  ],
  [
    'the workspace was created',
    ['onWorkspaceCreated'],
    { message: 'agent_session_operation_unknown' }
  ]
])('answers a failed worktree create when %s', async (_case, reported, expected) => {
  const runtime = {
    showRepo: async () => ({ id: 'repo', path: '/home/dev/app', kind: 'git' }),
    parts: {
      commands: { automations: {} },
      workspaceCreation: {
        createManagedWorktree: async (args: RuntimeManagedWorktreeCreateArgs) => {
          for (const report of reported) {
            args[report]?.('repo::/home/dev/x')
          }
          throw new Error(badBase.message)
        }
      }
    }
  }
  const context = contextOf(runtime)
  const refusal = trackWorktreeCreateRefusal()
  const failed = await agentLaunchWorkspaceFactory(context, 'claude', refusal)
    .createWorktree({ create: { repo: 'id:repo', name: 'x' }, startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(
    failed,
    'create-worktree',
    trackTerminalSpawnDispatch(),
    refusal
  )
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(failed, code), context)
  const request = { id: '1', authToken: 't', method: 'agent.launchReplay' }

  expect(mapDispatcherError(request, { runtimeId: 'host' }, answer)).toMatchObject({
    error: expected
  })
})

it('records a hook failure bounded and without terminal controls', () => {
  const error = new Error(
    `\u001b[31mhook failed\u001b[0m\u0007\r\nrun \u001b]0;title\u0007lint\u202e${'x'.repeat(9000)}`
  )
  const refusal = trackWorktreeCreateRefusal()
  expect(() => refusal.rethrow(error)).toThrow(error)

  const code = launchFailureWithoutEffectsCode(
    error,
    'create-worktree',
    trackTerminalSpawnDispatch(),
    refusal
  )
  expect(code).toMatch(/^hook failed\nrun lintx+$/)
  expect(code?.length).toBeLessThanOrEqual(128)
  const message = agentLaunchFailureMessage(error, 'create-worktree')
  expect(message).toMatch(/^hook failed\nrun lintx+$/)
  expect(message?.length).toBeLessThanOrEqual(4224)
})

it.skipIf(process.platform === 'win32')(
  'authorizes a worktree override only with its own terminal executable on the running host',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-wrapper-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    })
    vi.stubEnv('ORCA_EXTERNAL_CATALOG_AGENTS', 'dsh,opencode2')
    const listing = (name: string, flags?: { model: boolean; effort: boolean }) => {
      const json = JSON.stringify({ models: [], capabilities: { terminal_launch: flags } })
      const path = join(root, name)
      writeFileSync(
        path,
        `#!/bin/sh\n[ "$*" = "--orca-models-json" ] || exit 2\nprintf '%s\\n' '${json}'\n`,
        { mode: 0o755 }
      )
      return path
    }
    const chat = listing('chat', { model: true, effort: true })
    const command = listing('terminal wrapper')
    const settings = {
      agentCmdOverrides: { dsh: `"${command}" tui .` },
      agentChatCmdOverrides: { dsh: chat },
      disabledTuiAgents: []
    }
    let native = true
    const { runtime } = contextOf({
      parts: {
        host: { requireStore: () => ({ getSettings: () => settings }) },
        workers: { startsOrchestrationAgentOnNativeHost: async () => native }
      }
    })
    const model = '["llm","local/example"]'
    const request = AgentLaunch.parse({
      agent: 'dsh',
      surface: 'terminal',
      target: { kind: 'create-worktree', create: { repo: 'id:repo', name: 'new' } },
      sessionOptions: { model, effort: 'none' }
    })
    const launch = () => resolveUnlaunchedIntent(request, runtime, null)
    await expect(launch()).rejects.toMatchObject({ code: 'capability_unsupported' })
    listing('terminal wrapper', { model: true, effort: false })
    await expect(launch()).rejects.toMatchObject({ code: 'capability_unsupported' })
    listing('terminal wrapper', { model: true, effort: true })
    native = false
    await expect(launch()).rejects.toMatchObject({ code: 'capability_unsupported' })
    native = true
    vi.stubEnv('ORCA_EXTERNAL_CATALOG_AGENTS', 'qwen-code')
    await expect(launch()).rejects.toMatchObject({ code: 'capability_unsupported' })
    await expect(
      resolveUnlaunchedIntent({ ...request, sessionOptions: undefined }, runtime, null)
    ).resolves.toMatchObject({ decidedMode: { mode: 'terminal' } })
    vi.stubEnv('ORCA_EXTERNAL_CATALOG_AGENTS', 'dsh,opencode2')
    const { intent } = await launch()
    expect(() =>
      assertTerminalLaunchAdmissible(JSON.parse(JSON.stringify(intent)), 'terminal')
    ).toThrow(/Chat mode/)
    const { startup } = await buildWorktreeStartupForAgent({
      agent: 'dsh',
      settings: runtime.parts.host.requireStore().getSettings(),
      repo: { path: root },
      toSessionOptions: toAgentSessionOptions,
      launchPreferences: toAgentLaunchPreferences(intent.sessionOptions, 'dsh'),
      getLaunchRuntime: () => ({
        platform: process.platform,
        shell: 'posix',
        launchRuntime: {
          platform: process.platform,
          pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
        }
      })
    })
    expect(tokenizeStartupCommand(startup.command, 'posix')).toMatchObject({
      tokens: [command, 'tui', '.', '--model', model, '--effort', 'none']
    })
  }
)
