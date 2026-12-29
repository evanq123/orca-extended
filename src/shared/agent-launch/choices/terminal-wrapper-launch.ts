export type TerminalWrapperAgent = 'dsh' | 'opencode2'

export function isTerminalWrapperAgent(agent: string | undefined): agent is TerminalWrapperAgent {
  return agent === 'dsh' || agent === 'opencode2'
}

// A probe authorizes this one launch only. A client, stored preference or replay cannot supply it.
export const verifiedTerminalWrapper = Symbol('verifiedTerminalWrapper')

export type TerminalWrapperLaunch = {
  agent: TerminalWrapperAgent
  command: string
  executable: string
  prefix: readonly string[]
  model?: string
  effort?: string
}

export type TerminalWrapperApproval = {
  [verifiedTerminalWrapper]?: TerminalWrapperLaunch
}

export function terminalWrapperFor(
  options: (Readonly<Record<string, unknown>> & TerminalWrapperApproval) | undefined | null
): TerminalWrapperLaunch | undefined {
  return options?.[verifiedTerminalWrapper]
}

export function needsTerminalWrapperCheck(
  agent: string | undefined,
  options: Readonly<Record<string, unknown>> | undefined
): boolean {
  return (
    isTerminalWrapperAgent(agent) &&
    ((typeof options?.model === 'string' && !!options.model.trim()) ||
      (typeof options?.effort === 'string' && !!options.effort.trim()))
  )
}
