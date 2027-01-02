import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { app } from 'electron'
import { readLinuxPackageType } from './linux-package/linux-update-package-type'
import { rememberManagedUpdate } from './releases/fork-linux'
import { parse } from 'yaml'
import { FORK_REPO, forkReleaseUrl } from '#shared/updater/fork-release'
import type { ReleaseBuild, ReleaseChannel } from '#shared/updater/release-channel'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import { getMainHttpClient } from '../network/http-client'
import { UpdaterSetup } from './lifecycle/updater-setup'
import type { ReleaseBuildListOptions } from './releases/updater-release-build-cache'
import { AUTO_UPDATE_CHECK_INTERVAL_MS, ReleaseFeedPreflightError } from './lifecycle/updater-state'
import { compareVersions } from './releases/updater-fallback'
import { releaseSelectionPolicy } from './releases/updater-release-policy'
import { toDelayedUpdate } from './releases/updater-release-delay'
import {
  matchesNativeAsset,
  forkReleaseSchema,
  resolveForkRelease,
  type ForkManifest
} from './releases/fork-manifest'
import { downloadForkInstaller } from './releases/fork-download'

const api = `https://api.github.com/repos/${FORK_REPO}/releases`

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
  offer: ForkManifest | null = null

  constructor() {
    super()
    this.updater.feed.fork = this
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

  async pin(ignoreDelay: boolean): Promise<'ready' | 'not-available'> {
    const attempt = this.updater.check.attempts.activeId
    const team = this.updater.settings.teamPolicy()
    const current = app.getVersion()
    const { delayDays, minimumVersion } = releaseSelectionPolicy({
      version: current,
      team,
      variant: 'default',
      includePrerelease: false,
      memberChannel: null,
      ignoreDelay,
      getUpdateDelayDays: this.updater.settings.updateDelayDays
    })
    this.updater.check.recordDelayedUpdate(null)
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
      !this.updater.check.attempts.isActive(attempt)
    ) {
      return 'not-available'
    }
    const { version, tag } = build
    const delay = toDelayedUpdate(
      { tag, version, releasedAt: Date.parse(build.publishedAt) },
      delayDays
    )
    if (delay && delayDays > 0 && Date.parse(delay.availableAt) > Date.now()) {
      this.updater.check.recordDelayedUpdate({ ...delay, releaseUrl: build.releaseUrl })
      return 'not-available'
    }
    if (manifest.nativeAsset) {
      const linux = process.platform === 'linux'
      if (linux && (!process.env.APPIMAGE || (await readLinuxPackageType()) !== 'non-root')) {
        return 'not-available'
      }
      const metadata = linux ? 'latest-linux.yml' : 'latest-mac.yml'
      const doc = parse(await (await load(`${feed}/${metadata}`)).text(), { maxAliasCount: 0 })
      if (!matchesNativeAsset(doc, manifest)) {
        throw new Error('Update metadata does not match the fork release.')
      }
    }
    if (!this.updater.check.attempts.isActive(attempt)) {
      return 'not-available'
    }
    // Team approval compares against the verified monthly revision.
    this.updater.teamRules.pinApprovedFeed(feed, team, [version])
    this.offer = manifest
    return 'ready'
  }

  async launch(attempt: number): Promise<unknown> {
    if (this.offer?.nativeAsset) {
      return this.updater.check.launch(attempt)
    }
    if (!this.offer || !this.updater.check.attempts.isActive(attempt)) {
      return undefined
    }
    const { version, upstream } = this.offer
    this.updater.check.endLaunch()
    this.updater.check.releaseFromUser()
    this.updater.schedule.recordCompletedCheck()
    this.updater.schedule.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
    if (this.updater.teamRules.hold(version)) {
      return undefined
    }
    this.updater.available.offer(version)
    const releaseUrl = forkReleaseUrl(this.offer.tag)
    this.updater.available.setReleaseUrl(releaseUrl)
    this.updater.status.send({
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

  async prepareNativeDownload(version: string): Promise<void> {
    const { available, teamRules } = this.updater
    const offer = this.offer
    if (
      !offer?.nativeAsset ||
      offer.version !== version ||
      available.releaseUrl !== forkReleaseUrl(offer.tag) ||
      (process.platform === 'linux' && !(await rememberManagedUpdate(offer))) ||
      this.offer !== offer ||
      available.version !== version ||
      !teamRules.allows(version)
    ) {
      throw new Error('Cannot verify the fork update or save its receipt.')
    }
    if (process.platform === 'darwin') {
      // The signed ZIP has no blockmap. Avoid fetching one from a different dated release.
      this.updater.feed.autoUpdater().disableDifferentialDownload = true
    }
  }

  downloadInstaller(automatic: boolean): void {
    const { available, status: publisher } = this.updater
    const offer = this.offer
    if (
      automatic ||
      available.isDownloadInFlight ||
      !offer ||
      publisher.current.state !== 'available' ||
      publisher.current.version !== offer.version ||
      publisher.current.releaseUrl !== forkReleaseUrl(offer.tag) ||
      this.updater.teamRules.hold(offer.version)
    ) {
      return
    }
    const status = publisher.current
    const { version } = offer
    available.beginDownload(version, false)
    const progress = (percent: number): void =>
      this.updater.status.send({ state: 'downloading', version, percent })
    progress(0)
    void downloadForkInstaller(
      offer,
      progress,
      () => this.offer === offer && this.updater.teamRules.allows(version)
    )
      .then(() => this.updater.status.send(status))
      .catch(() =>
        this.updater.status.send({
          state: 'error',
          version,
          userInitiated: true,
          message:
            'Could not download, verify or open the fork installer. Check for updates to retry.',
          retryable: true
        })
      )
      .finally(() => {
        available.endDownload()
      })
  }
}
