import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { killLoginProcessTree, spawnLogin } from './login/codex-login-process-tree'
import { billingActions } from './account-management/codex-api-key-registration'
import type {
  CodexApiKeyUpdate,
  CodexRateLimitAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type { ShownCodexResetResult } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  CodexResetCreditExpectedScope,
  ShownCodexResetOffer
} from '../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { CodexRuntimeHomeService } from './runtime-home-service'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { CodexAccountSelectionTarget } from '../../shared/agent-accounts/codex/codex-selection-lane'
import { CodexAccountIdentity } from './credentials/codex-account-identity'
import { CodexConfigMirror } from './managed-homes/codex-config-mirror'
import { buildCodexLoginProxyEnv, runCodexLoginSession } from './login/codex-login-session'
import { CodexManagedHomePath } from './managed-homes/codex-managed-home-path'
import { CodexManagedHomeLifecycle } from './managed-homes/codex-managed-home-lifecycle'
import { CodexResetCreditCoordinator } from './reset-credits/codex-reset-credit-coordinator'
import { CodexAccountSelection } from './account-management/codex-account-selection'
import {
  HostAccountMutationQueue,
  markManagedAccountSignedOut
} from '../providers/accounts/host-account-mutation-queue'
import { CodexAccountRegistration } from './account-management/codex-account-registration'
import type {
  CodexAccountAddTarget,
  CodexAccountReauthenticateOptions,
  CodexAccountServiceLifecycle,
  CodexResetCreditConsumeResult
} from './account-management/codex-account-service-types'
import { toCodexManagedAccountSummary } from './account-management/codex-account-service-types'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { HostAccountSignInChannel } from '../../shared/agent-accounts/host-account-sign-in-types'
import { createSignInTracker, type PendingSignIn } from '../telemetry/account-sign-in-telemetry'

export class CodexAccountService {
  // Serialize settings read-modify-write operations to prevent overlapping account changes losing updates.
  private readonly mutations: HostAccountMutationQueue
  readonly accountMutationIdle = () => this.mutations.idle()

  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutations.person(operation)
  }
  private readonly renameListeners = new Set<() => void>()
  private pendingLoginUrl: string | null = null
  private readonly pendingLoginUrlListeners = new Set<(url: string | null) => void>()
  private openLoginUrl: ((url: string) => void) | null = null
  private readonly signIn = createSignInTracker(
    'codex',
    () => this.store.getSettings().codexManagedAccounts
  )
  private readonly supersedePendingLogin = this.signIn.supersede
  private readonly identity: CodexAccountIdentity
  private readonly configMirror: CodexConfigMirror
  private readonly managedHomePaths: CodexManagedHomePath
  private readonly managedHomes: CodexManagedHomeLifecycle
  private readonly resetCredits: CodexResetCreditCoordinator
  private readonly selection: CodexAccountSelection
  readonly billing: ReturnType<typeof billingActions>
  private readonly registration: CodexAccountRegistration

  constructor(
    private readonly store: Store,
    rateLimits: RateLimitService,
    private readonly runtimeHome: CodexRuntimeHomeService,
    lifecycle: CodexAccountServiceLifecycle = {},
    private readonly resolveBaseEnvironment?: () => Promise<Record<string, string>>
  ) {
    this.mutations = new HostAccountMutationQueue('codex', store)
    this.managedHomePaths = new CodexManagedHomePath()
    this.managedHomes = new CodexManagedHomeLifecycle(this.managedHomePaths, (home) =>
      runtimeHome.whenRunningAccountHistoryPassEnds(home)
    )
    this.identity = new CodexAccountIdentity((path, accountId) =>
      this.managedHomePaths.assert(path, accountId)
    )
    this.configMirror = new CodexConfigMirror(store, (path, accountId) =>
      this.managedHomePaths.assert(path, accountId)
    )
    this.resetCredits = new CodexResetCreditCoordinator({
      store,
      rateLimits,
      runtimeHome,
      managedHomePaths: this.managedHomePaths,
      serializeMutation: (operation) => this.serializeMutation(operation),
      getSnapshot: () => this.selection.snapshot(),
      toSummary: (account) =>
        toCodexManagedAccountSummary(account, store.getSettings().managedAccountDisplayNames)
    })
    this.selection = new CodexAccountSelection({
      store,
      rateLimits,
      runtimeHome,
      configMirror: this.configMirror,
      lifecycle,
      resolveSystemDefault: async () =>
        this.identity.resolveSystemDefault(await this.configMirror.readHostLoginConfig()),
      readIdentityFromHostHome: (path, accountId, validate) =>
        this.identity.readFromTrustedHome(
          this.managedHomePaths.assertHostOwnership(path, accountId),
          validate
        ),
      removeManagedHome: this.managedHomes.safeRemove.bind(this.managedHomes),
      discardResetAttempts: (accountId) => this.resetCredits.discardForRemovedAccount(accountId)
    })
    this.billing = billingActions(
      { selection: this.selection, managedHomePaths: this.managedHomePaths, rateLimits, store },
      (op) => this.serializeMutation(op)
    )
    this.registration = new CodexAccountRegistration({
      store,
      rateLimits,
      runtimeHome,
      readIdentityFromHome: this.identity.readFromHome.bind(this.identity),
      selection: this.selection,
      configMirror: this.configMirror,
      managedHomePaths: this.managedHomePaths,
      managedHomes: this.managedHomes,
      onAccountReauthenticated: lifecycle.onAccountReauthenticated
    })
    // Host homes finish within this tick; a WSL home's check runs in the distro, off the main thread.
    void this.configMirror.safeSyncToManagedHomes()
  }

  /** Expose runtime-home status without preparing a launch home. */
  get runtimeHomeService(): CodexRuntimeHomeService {
    return this.runtimeHome
  }

  async listAccounts(): Promise<CodexRateLimitAccountsState> {
    return this.selection.list()
  }

  saveApiKey(update: CodexApiKeyUpdate): Promise<CodexRateLimitAccountsState> {
    return this.serializeMutation(() => this.registration.saveApiKey(update))
  }

  async addAccount(target?: CodexAccountAddTarget): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const way = target?.copyLink ? 'copy_link' : 'browser'
    const login = (home: string) => this.runCodexLogin(attempt, home, undefined, target?.copyLink)
    const queued = this.serializeMutation(() =>
      attempt.watch(way, target ?? {}, () => this.registration.add(target, login))
    )
    return queued.finally(attempt.end)
  }

  /** Adds a host account, or re-authenticates `accountId`, through a device code opened on another device. */
  async signInWithDeviceCode(
    channel: HostAccountSignInChannel,
    accountId?: string
  ): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const login = (home: string): Promise<void> => this.runCodexLogin(attempt, home, channel)
    const queued = this.serializeMutation(() => {
      const done = () =>
        accountId
          ? this.registration.reauthenticate(accountId, undefined, login)
          : this.registration.add({ runtime: 'host' }, login)
      return attempt.watch('device', { accountId }, done, channel)
    })
    return queued.finally(attempt.end)
  }

  cancelPendingLogin(): boolean {
    return this.signIn.cancel()
  }

  /** Pending sign-in link for late-joining renderers. */
  getPendingLoginUrl(): string | null {
    return this.pendingLoginUrl
  }

  /** Subscribe to pending sign-in link updates; returns a teardown function. */
  onPendingLoginUrlChanged(listener: (url: string | null) => void): () => void {
    this.pendingLoginUrlListeners.add(listener)
    return () => {
      this.pendingLoginUrlListeners.delete(listener)
    }
  }

  /** The desktop supplies a link opener; orcad leaves it unset. */
  setLoginUrlOpener(opener: ((url: string) => void) | null): void {
    this.openLoginUrl = opener
  }

  private setPendingLoginUrl(url: string | null): void {
    // Suppress duplicate login-link broadcasts to every window.
    if (this.pendingLoginUrl === url) {
      return
    }
    this.pendingLoginUrl = url
    for (const listener of this.pendingLoginUrlListeners) {
      listener(url)
    }
  }

  /** Import credentials from a terminal login on a headless host. */
  async addAccountFromHome(
    sourceHome: string,
    target?: CodexAccountAddTarget
  ): Promise<CodexRateLimitAccountsState> {
    return this.serializeMutation(() => this.registration.addFromHome(sourceHome, target))
  }

  async reauthenticateAccount(
    accountId: string,
    options?: CodexAccountReauthenticateOptions
  ): Promise<CodexRateLimitAccountsState> {
    const attempt = this.signIn.begin()
    const login = (home: string) => this.runCodexLogin(attempt, home)
    const run = () => this.registration.reauthenticate(accountId, options, login)
    const queued = this.serializeMutation(() => attempt.watch('browser', { accountId }, run))
    return queued.finally(attempt.end)
  }

  async removeAccount(accountId: string): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.serializeMutation(() => this.selection.remove(accountId))
  }

  // Outside the mutation queue: a pending sign-in can hold it for minutes, and this
  // synchronous write touches no state a queued account change reads.
  renameAccount(
    accountId: string,
    displayName: string | null
  ): Promise<CodexRateLimitAccountsState> {
    const before = this.store.getSettings().managedAccountDisplayNames
    const state = this.selection.rename(accountId, displayName)
    // Account streams otherwise republish only on usage changes; an unchanged name writes nothing.
    if (this.store.getSettings().managedAccountDisplayNames !== before) {
      for (const listener of this.renameListeners) {
        listener()
      }
    }
    return state
  }

  /** Listeners live as long as their account stream subscription. */
  onAccountRenamed(listener: () => void): () => void {
    this.renameListeners.add(listener)
    return () => {
      this.renameListeners.delete(listener)
    }
  }

  async selectAccount(accountId: string | null): Promise<CodexRateLimitAccountsState> {
    return this.selectAccountForTarget(accountId)
  }

  async selectAccountForTarget(
    accountId: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    this.supersedePendingLogin()
    return this.mutations.person(() => this.selection.select(accountId, target), 'select')
  }

  selectHostAccountIfIdle(accountId: string, beforeCommit: (stillIdle: () => boolean) => void) {
    return this.mutations.automaticSwitchIfIdle((stillIdle) =>
      this.selection.select(accountId, { runtime: 'host' }, () => beforeCommit(stillIdle))
    )
  }

  markAccountSignedOut(accountId: string, signedOutAt: number): Promise<void> {
    return this.serializeMutation(async () => {
      const next = markManagedAccountSignedOut(
        this.store.getSettings().codexManagedAccounts,
        accountId,
        signedOutAt
      )
      if (next) {
        this.store.updateSettings({ codexManagedAccounts: next })
      }
    })
  }

  consumeRateLimitResetCredit(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
  ): Promise<CodexResetCreditConsumeResult> {
    return this.resetCredits.consume(idempotencyKey, expectedScope)
  }

  consumeShownRateLimitResetCredit(
    shown: ShownCodexResetOffer | null
  ): Promise<ShownCodexResetResult> {
    return this.resetCredits.consumeShown(shown)
  }

  private async runCodexLogin(
    attempt: PendingSignIn,
    managedHomePath: string,
    deviceChannel?: HostAccountSignInChannel,
    copyLink = false
  ): Promise<void> {
    attempt.check()
    // A device flow cancelled while queued must never spawn a login.
    if (deviceChannel?.signal.aborted) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    deviceChannel?.signal.addEventListener('abort', attempt.cancel, { once: true })
    try {
      const settings = this.store.getSettings()
      await runCodexLoginSession(managedHomePath, {
        resolveBaseEnvironment: this.resolveBaseEnvironment,
        configuredCommand: settings.agentCmdOverrides?.codex,
        proxyEnv: buildCodexLoginProxyEnv(settings),
        wslCommand: windowsSystem32Binary('wsl.exe'),
        spawn: spawnLogin,
        killProcessTree: killLoginProcessTree,
        setCancel: attempt.setCancel,
        onAuthUrl: (url) => this.setPendingLoginUrl(url),
        copyLink,
        openAuthUrl: copyLink ? null : this.openLoginUrl,
        ...(deviceChannel
          ? {
              deviceAuth: {
                onPrompt: ({ url, userCode }) =>
                  deviceChannel.onPrompt({ url, userCode, needsCode: false })
              }
            }
          : {})
      })
    } finally {
      deviceChannel?.signal.removeEventListener('abort', attempt.cancel)
      // Clear the link and cancellation handle when their login server ends.
      attempt.setCancel(null)
      this.setPendingLoginUrl(null)
    }
  }
}
