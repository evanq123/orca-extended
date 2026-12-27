import { mapSettledWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { app } from 'electron'
import { rememberManagedUpdate, matchesLinuxAsset } from './releases/fork-linux'
import { parse } from 'yaml'
import { FORK_REPO, forkReleaseUrl } from '../../shared/updater/fork-release'
import type { ReleaseBuild, ReleaseChannel } from '../../shared/updater/release-channel'
import type { UpdateCheckOptions, UpdateStatus } from '../../shared/updater/update-status-types'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import { getMainHttpClient } from '../network/http-client'
import { UpdaterSetup } from './lifecycle/updater-setup'
import type { ReleaseBuildListOptions } from './releases/updater-release-build-cache'
import { AUTO_UPDATE_CHECK_INTERVAL_MS, ReleaseFeedPreflightError } from './lifecycle/updater-state'
import { compareVersions } from './releases/updater-fallback'
import { releaseSelectionPolicy } from './releases/updater-release-policy'
import { toDelayedUpdate } from './releases/updater-release-delay'
import { forkReleaseSchema, resolveForkRelease } from './releases/fork-manifest'
import { downloadForkInstaller } from './releases/fork-download'

const api = `https://api.github.com/repos/${FORK_REPO}/releases`
const native = process.platform === 'linux'

async function load(url: string): Promise<Response> {
  const response = await getMainHttpClient().fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) {
    throw new ReleaseFeedPreflightError(
      'manifest-unavailable',
      'default',
      'Cannot read fork release'
    )
  }
  return response
}

async function loadJson(url: string): Promise<unknown> {
  return (await load(url)).json()
}

export class ForkUpdater extends UpdaterSetup {
  protected override async checkForUpdateNudge(): Promise<void> {
    // Upstream campaigns target the official builds only.
  }
  protected override scheduleUpdateNudgeCheck(): void {
    // Only the normal daily timer is used.
  }
  override getRemoteServerUpdateSupport(): ReturnType<
    UpdaterSetup['getRemoteServerUpdateSupport']
  > {
    return {
      installMode: this.updateInstallMode,
      automatic: false,
      reason: 'manual-service-update-required'
    }
  }

  override checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    if (
      options?.targetTag ||
      options?.localBuild ||
      (options?.channel && options.channel !== 'stable')
    ) {
      this.sendStatus({
        state: 'error',
        userInitiated: true,
        message: 'Only the latest stable fork release is supported.'
      })
      return
    }
    super.checkForUpdatesFromMenu({ ignoreUpdateDelay: options?.ignoreUpdateDelay })
  }

  override async listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    _options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    if (channel !== 'stable') {
      return []
    }
    const releases = forkReleaseSchema.array().parse(await loadJson(api))
    const results = await mapSettledWithConcurrency(releases, 4, (release) =>
      resolveForkRelease(release, process.platform, process.arch, loadJson)
    )
    return results.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value.build] : []
    )
  }

  protected override async pinDefaultReleaseFeed(): Promise<'ready' | 'not-available'> {
    const attempt = this.checkAttempts.activeId
    const team = this.getTeamUpdatePolicy?.()
    const current = app.getVersion()
    const { delayDays, minimumVersion } = releaseSelectionPolicy({
      version: current,
      team,
      variant: 'default',
      includePrerelease: false,
      memberChannel: null,
      ignoreDelay: this.ignoreUpdateDelayOnce,
      getUpdateDelayDays: this.getUpdateDelayDays
    })
    this.ignoreUpdateDelayOnce = false
    this.delayedUpdate = null
    const release = await resolveForkRelease(
      forkReleaseSchema.parse(await loadJson(`${api}/latest`)),
      process.platform,
      process.arch,
      loadJson
    )
    if (!release) {
      return 'not-available'
    }
    const { build, manifest, feed } = release
    if (
      manifest.daemonProtocolVersion < PROTOCOL_VERSION ||
      !build.publishedAt ||
      compareVersions(build.version, current) <= 0 ||
      (minimumVersion && compareVersions(build.version, minimumVersion) < 0) ||
      attempt === null ||
      !this.checkAttempts.isActive(attempt)
    ) {
      return 'not-available'
    }
    const { version, tag } = build
    const delay = toDelayedUpdate(
      { tag, version, releasedAt: Date.parse(build.publishedAt) },
      delayDays
    )
    if (delay && delayDays > 0 && Date.parse(delay.availableAt) > Date.now()) {
      this.delayedUpdate = { ...delay, releaseUrl: build.releaseUrl }
      return 'not-available'
    }
    if (native) {
      if (!process.env.APPIMAGE) {
        return 'not-available'
      }
      const doc = parse(await (await load(`${feed}/latest-linux.yml`)).text(), { maxAliasCount: 0 })
      if (!matchesLinuxAsset(doc, manifest)) {
        throw new Error('Linux update metadata does not match the fork release.')
      }
    }
    if (!this.checkAttempts.isActive(attempt)) {
      return 'not-available'
    }
    // Team approval compares against the verified monthly revision.
    this.pinTeamApprovedReleaseFeed(feed, team, [version])
    this.forkOffer = manifest
    return 'ready'
  }

  protected override async launchUpdateCheck(attempt: number): Promise<unknown> {
    if (native) {
      return super.launchUpdateCheck(attempt)
    }
    if (!this.forkOffer || !this.checkAttempts.isActive(attempt)) {
      return undefined
    }
    const { version, upstream } = this.forkOffer
    this.clearBackgroundCheckLaunchPending()
    this.userInitiatedCheck = false
    this.backgroundCheckPromotedToUserInitiated = false
    this.recordCompletedUpdateCheck()
    this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    if (this.holdUpdateForTeamPolicy(version)) {
      return undefined
    }
    this.availableVersion = version
    const releaseUrl = forkReleaseUrl(this.forkOffer.tag)
    this.availableReleaseUrl = releaseUrl
    this.sendStatus({
      state: 'available',
      version,
      releaseUrl,
      changelog: {
        releasesBehind: null,
        release: {
          title: `Orca fork ${version}`,
          description: `Based on Orca ${upstream}. ${process.platform === 'win32' ? 'Unsigned Windows installer' : 'Unnotarized macOS disk image'}. Manual installation required.`,
          releaseNotesUrl: releaseUrl
        }
      }
    })
    return undefined
  }

  protected override sendStatus(status: UpdateStatus, options?: { force?: boolean }): void {
    // Download progress and install retries may arrive after the renderer lost its changelog.
    if (
      (status.state === 'downloading' ||
        status.state === 'downloaded' ||
        status.state === 'error') &&
      this.availableReleaseUrl &&
      (status.version === undefined || status.version === this.availableVersion)
    ) {
      super.sendStatus({ ...status, releaseUrl: this.availableReleaseUrl }, options)
      return
    }
    super.sendStatus(status, options)
  }

  override downloadUpdate(automatic = false): void {
    if (native) {
      if (
        this.downloadInFlight ||
        !this.forkOffer ||
        this.availableVersion !== this.forkOffer.version ||
        this.availableReleaseUrl !== forkReleaseUrl(this.forkOffer.tag)
      ) {
        return
      }
      const offer = this.forkOffer
      this.downloadInFlight = true
      void rememberManagedUpdate(offer).then((recorded) => {
        this.downloadInFlight = false
        if (this.forkOffer !== offer || this.availableVersion !== offer.version || !recorded) {
          this.sendStatus({
            state: 'error',
            userInitiated: !automatic,
            message: 'Cannot verify the fork update or save its receipt.'
          })
          return
        }
        super.downloadUpdate(automatic)
      })
      return
    }
    const offer = this.forkOffer
    if (
      automatic ||
      this.downloadInFlight ||
      !offer ||
      this.currentStatus.state !== 'available' ||
      this.currentStatus.version !== offer.version ||
      this.currentStatus.releaseUrl !== forkReleaseUrl(offer.tag) ||
      this.holdUpdateForTeamPolicy(offer.version)
    ) {
      return
    }
    const status = this.currentStatus
    const { version } = offer
    this.downloadInFlight = true
    const progress = (percent: number): void =>
      this.sendStatus({ state: 'downloading', version, percent })
    progress(0)
    void downloadForkInstaller(offer, progress, () => this.allowsCurrentTeamUpdate(version))
      .then(() => this.sendStatus(status))
      .catch(() =>
        this.sendStatus({
          state: 'error',
          version,
          userInitiated: true,
          message:
            'Could not download, verify or open the fork installer. Check for updates to retry.',
          retryable: true
        })
      )
      .finally(() => {
        this.downloadInFlight = false
      })
  }
}
