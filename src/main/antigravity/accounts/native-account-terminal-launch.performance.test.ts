// Perf contract for PR #59319: Antigravity terminal launch fallback must not multiply
// credential-authority probes, cold vault reads, or failing native credential reads per spawn.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { LocalPtyLaunchPlan } from '../../providers/local-pty/local-pty-launch-plan'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID
} from '#shared/secure-storage/windows-security-addon.test-fixture'
import { hardenedDaclSddl } from '#shared/secure-storage/windows-secure-dacl'
import { AgyAccountSelection } from './agy-account-selection'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
let dir: string | undefined

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

describe('Antigravity terminal launch perf contract (#59319)', () => {
  it('deduplicates concurrent cold atLaunch() vault reads across N=100 and N=1000 callers', async () => {
    for (const count of [100, 1000]) {
      const selection = new AgyAccountSelection()
      let reads = 0
      selection.readWith(async () => {
        reads += 1
        await Promise.resolve()
        selection.note({
          selectedAccountId: 'acc-a',
          accounts: [{ id: 'acc-a', email: 'a@example.invalid' }]
        })
      })

      const results = await Promise.all(Array.from({ length: count }, () => selection.atLaunch()))
      expect(reads).toBe(1)
      expect(results.every((value) => value === 'acc-a')).toBe(true)
    }
  })

  it('checks pane authority once without reading a native credential on terminal launch or handoff', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.resetModules()
    dir = mkdtempSync(join(tmpdir(), 'orca-agy-term-perf-'))
    const homeDir = join(dir, 'home')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    for (const key of [
      'SSH_TTY',
      'SSH_CLIENT',
      'SSH_CONNECTION',
      'WSL_DISTRO_NAME',
      'WSL_INTEROP',
      'AGY_ADC_AUTH'
    ]) {
      vi.stubEnv(key, '')
    }
    vi.stubEnv('USERPROFILE', homeDir)

    const [
      { setAppEnvironment },
      { setSecretStore },
      { setWindowsSecurityForTests },
      authorityModule,
      { getAntigravityAccountVaultPath },
      { prepareAntigravityAccountForSpawnOptions, prepareAntigravityAccountForTerminalLaunch },
      { buildLocalPtySpawnEnvironment },
      { LocalPtyProvider },
      { configureLocalPtyProvider },
      { localProvider }
    ] = await Promise.all([
      import('#shared/app-lifecycle/app-environment'),
      import('#shared/secure-storage/secret-store'),
      import('#shared/secure-storage/windows-security-addon'),
      import('../credentials/agy-launch-credential-authority'),
      import('./native-account-host'),
      import('./native-account-launch'),
      import('../../providers/local-pty/local-pty-spawn-environment'),
      import('../../providers/local-pty/local-pty-provider'),
      import('../../ipc/pty/provider/local-configure'),
      import('../../providers/pty/registry')
    ])

    const fakeSecurity = createFakeWindowsSecurity()
    let readCount = 0
    const rawRead = fakeSecurity.readGenericCredential
    fakeSecurity.readGenericCredential = (target) => {
      if (target === 'gemini:antigravity') {
        readCount += 1
      }
      return rawRead(target)
    }
    setWindowsSecurityForTests(fakeSecurity)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
      decryptString: (value) => Buffer.from(value.toString().slice(7), 'base64').toString()
    })
    const environment: AppEnvironment = {
      getPath: (name) => (name === 'home' ? homeDir : join(dir!, 'user-data')),
      getAppPath: () => dir!,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    }
    setAppEnvironment(environment)
    fakeSecurity.dacls.set(getAntigravityAccountVaultPath(), hardenedDaclSddl(FAKE_USER_SID, false))

    const authoritySpy = vi.spyOn(authorityModule, 'agyLaunchIsForeign')

    // 1. No-vault launches: exactly 1 authority probe (for pane authority) and 0 native reads.
    for (const count of [10, 100]) {
      authoritySpy.mockClear()
      readCount = 0
      for (let i = 0; i < count; i += 1) {
        await prepareAntigravityAccountForTerminalLaunch({
          launchAgent: 'antigravity',
          env: { ORCA_PANE_KEY: PANE_KEY }
        })
      }
      expect(authoritySpy).toHaveBeenCalledTimes(count)
      expect(readCount).toBe(0)
    }

    // Capture LocalPtyProvider's configured buildSpawnEnv to prove the handoff skips duplicate prep.
    type ConfiguredOptions = ReturnType<
      Parameters<typeof buildLocalPtySpawnEnvironment>[0]['getOptions']
    >
    let capturedOptions: ConfiguredOptions | undefined
    expect(localProvider).toBeInstanceOf(LocalPtyProvider)
    if (localProvider instanceof LocalPtyProvider) {
      vi.spyOn(localProvider, 'configure').mockImplementation((options) => {
        capturedOptions = options
      })
    }
    configureLocalPtyProvider({ trustedTerminalHandleEnv: new Set() })
    expect(capturedOptions?.buildSpawnEnv).toBeDefined()

    for (const count of [10, 100]) {
      authoritySpy.mockClear()
      readCount = 0
      for (let i = 0; i < count; i += 1) {
        const spawnOptions: Parameters<typeof buildLocalPtySpawnEnvironment>[0]['spawn'] = {
          cols: 80,
          rows: 24,
          launchAgent: 'antigravity',
          command: 'agy',
          env: { ORCA_PANE_KEY: PANE_KEY },
          envToDelete: []
        }
        const notice = await prepareAntigravityAccountForSpawnOptions({
          launchAgent: 'antigravity',
          command: 'agy',
          connectionId: undefined,
          isWsl: false,
          env: spawnOptions.env,
          envToDelete: spawnOptions.envToDelete,
          isDaemonHostSpawn: false,
          spawnOptions
        })
        expect(spawnOptions.antigravityAccountPrepared).toBe(true)
        expect(notice).toBeUndefined()
        const plan: LocalPtyLaunchPlan = {
          startupAgentRecognition: null,
          defaultCwd: dir!,
          cwd: dir!,
          wslInfo: null,
          worktreeWslContext: undefined,
          preferredWslContext: undefined,
          launchWslContext: undefined,
          shellPath: 'powershell.exe',
          shellArgs: [],
          effectiveCwd: dir!,
          validationCwd: dir!,
          startupCommandDeliveredInShellArgs: false,
          windowsFallbackAttempts: [],
          shellReadyLaunch: null,
          getFallbackShellReadyConfig: undefined,
          primaryPreLaunchEnv: {},
          isWslShell: false,
          launchWslDistro: null
        }
        await buildLocalPtySpawnEnvironment({
          id: `pty-${i}`,
          spawn: spawnOptions,
          getOptions: () => capturedOptions!,
          plan
        })
      }
      expect(authoritySpy).toHaveBeenCalledTimes(count)
      expect(readCount).toBe(0)
    }
  })
})
