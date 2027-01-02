import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { ForkUpdater } from '../fork-updater'
import { forkAssetName, forkDownloadFeed, forkReleaseUrl } from '#shared/updater/fork-release'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '2027.2.10',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../update-blocked-marker', () => ({ reportUpdateBlockedMarker: async () => {} }))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => native }))
vi.mock('../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: read }) }))
vi.mock('./fork-download', () => ({ downloadForkInstaller: () => install() }))

const tag = 'v2027.02.09.2.orca.1.4.326'
const version = '2027.2.11'
const manifest = {
  tag,
  version,
  upstream: '1.4.326',
  commit: 'a'.repeat(40),
  daemonProtocolVersion: PROTOCOL_VERSION
}
const read = vi.fn<(url: string) => Promise<Response>>()
const install = vi.fn(async () => {})
const native = Object.assign(new EventEmitter(), {
  allowDowngrade: true,
  autoInstallOnAppQuit: false,
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(),
  downloadUpdate: vi.fn(async () => []),
  quitAndInstall: vi.fn()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const emitter of [app, autoUpdater, powerMonitor, native]) {
    emitter.removeAllListeners()
  }
  vi.clearAllMocks()
})

it('checks the dated manifest before using the installer for the running host', async () => {
  const system = process.platform
  vi.useFakeTimers({ now: Date.parse('2027-03-01T00:00:00Z') })
  vi.stubEnv('APPIMAGE', system === 'linux' ? '/fixture/orca.AppImage' : undefined)
  vi.stubEnv('ORCA_MANAGED_APPIMAGE', undefined)
  const name = forkAssetName(system, process.arch)
  expect(name).toBeTruthy()
  const file = { name, sha512: `${'a'.repeat(86)}==`, size: 1234567 }
  const mac = system === 'darwin' && process.arch === 'arm64'
  const managed = system === 'linux' || mac
  const payload = mac ? { ...file, name: 'orca-macos-arm64.zip', size: 2345678 } : file
  const files = mac ? [file, payload] : [file]
  const metadata = mac ? 'latest-mac.yml' : 'latest-linux.yml'
  const info = {
    version,
    files: [{ ...payload, url: payload.name }],
    vendor: { daemonProtocolVersion: PROTOCOL_VERSION },
    path: payload.name,
    sha512: file.sha512
  }
  const release = {
    tag_name: tag,
    name: null,
    draft: false,
    prerelease: false,
    published_at: '2027-02-09T12:00:00Z',
    assets: [...files, { name: metadata }, { name: 'fork-release.json' }]
  }
  const url = forkDownloadFeed(tag)
  read.mockImplementation(async (request) => {
    if (request === 'https://api.github.com/repos/evanq123/orca-extended/releases/latest') {
      return Response.json(release)
    }
    if (request === `${url}/fork-release.json`) {
      return Response.json({ ...manifest, files })
    }
    if (request === `${url}/${metadata}`) {
      return Response.json(info)
    }
    throw new Error('Unexpected update source')
  })
  native.checkForUpdates.mockImplementation(async () => {
    native.emit('checking-for-update')
    native.emit('update-available', info)
  })
  const updater = new ForkUpdater()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.parse('2027-03-01T00:00:00Z') })
  expect(native.allowDowngrade).toBe(false)
  expect(native.setFeedURL).not.toHaveBeenCalled()
  expect(updater.getRemoteServerUpdateSupport().automatic).toBe(false)
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(1)
  expect(native.setFeedURL).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url }))
  expect(updater.getUpdateStatus()).toMatchObject({
    state: 'available',
    version,
    releaseUrl: forkReleaseUrl(tag)
  })
  if (managed) {
    native.downloadUpdate.mockImplementationOnce(async () => {
      native.emit('update-downloaded', { ...info, sha512: 'wrong' })
      return []
    })
  }
  updater.downloadUpdate()
  await vi.advanceTimersByTimeAsync(1)
  expect(native.checkForUpdates).toHaveBeenCalledTimes(managed ? 1 : 0)
  expect(native.downloadUpdate).toHaveBeenCalledTimes(managed ? 1 : 0)
  expect(install).toHaveBeenCalledTimes(managed ? 0 : 1)
  expect(native.quitAndInstall).not.toHaveBeenCalled()
  if (managed) {
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })
    native.emit('update-downloaded', info)
    updater.applyTeamPolicyBeforeQuit()
    expect(native.autoInstallOnAppQuit).toBe(false)
    native.downloadUpdate.mockImplementationOnce(async () => {
      native.emit('update-downloaded', info)
      return []
    })
    updater.downloadUpdate()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      version,
      releaseUrl: forkReleaseUrl(tag)
    })
    expect(native.autoInstallOnAppQuit).toBe(!mac)
  }
})
