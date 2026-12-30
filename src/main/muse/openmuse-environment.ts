import { stripStockMuseEnvironment } from '../pty/host-env/openmuse-launch-environment'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { resolveHomeDirOverride } from '../filesystem/home-path-expansion'

export function isStockMuseCommand(command: string): boolean {
  return /^muse(?:\.(?:cmd|exe|bat|ps1|sh))?$/i.test(basename(command))
}

export function resolveOpenMuseHome(env: NodeJS.ProcessEnv): string {
  const home =
    readEnvironmentVariable(env, process.platform === 'win32' ? 'USERPROFILE' : 'HOME') || homedir()
  const read = (key: string) =>
    resolveHomeDirOverride(readEnvironmentVariable(env, key) ?? process.env[key], home)
  const portable = read('LLM_HARNESS_HOME')
  return portable
    ? join(portable, 'data', 'homes', 'openmuse')
    : (read('OPENMUSE_HOME') ?? join(home, '.openmuse'))
}

// Provider processes overlay process.env again after resolution, including for sessionless probes.
export function prepareOpenMuseEnvironment(env: NodeJS.ProcessEnv, accountDir: string): string[] {
  if (!isAbsolute(accountDir)) {
    throw new Error('OpenMuse requires an absolute account home')
  }
  // The wrapper resolves its own installation using XDG before isolating the child.
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'OPENMUSE_HOME') {
        delete env[key]
      }
    }
  }
  env.OPENMUSE_HOME = accountDir
  return stripStockMuseEnvironment(env)
}
