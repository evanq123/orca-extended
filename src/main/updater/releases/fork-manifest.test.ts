import { expect, it } from 'vitest'
import { getReleaseNotesUrlForVersion } from '#shared/updater/release-channel'
import {
  matchesNativeAsset,
  forkReleaseSchema,
  parseForkManifest,
  resolveForkRelease
} from './fork-manifest'
import { fetchChangelog } from './updater-changelog'

const intel = {
  name: 'orca-macos-x64.dmg',
  size: 6452293,
  sha512: 'oaHeWBlEC6p1vrKq37cKvB6YVqKo51aoO+5mEOOw9pU+nIF5LZnlkqnrjY+vj5GBHjb4bS7Byob1CJxPsU+jog=='
}
const manifest = {
  tag: 'v2027.02.09.2.orca.1.4.323',
  version: '2027.2.17',
  upstream: '1.4.323',
  commit: 'd0ea8932dcc60124d16507afa9c7b3b31a541d27',
  daemonProtocolVersion: 75,
  files: [intel]
}

it('binds the monthly version and exact upstream to the published dated tag', () => {
  const parse = (value: unknown, tag = manifest.tag) =>
    parseForkManifest(value, tag, 'darwin', 'x64')
  expect(parse(manifest).asset.name).toBe('orca-macos-x64.dmg')
  expect(() => parse({ ...manifest, tag: undefined })).toThrow(/tag/)
  expect(() => parse(manifest, 'v2027.02.09.3.orca.1.4.323')).toThrow('tag and manifest disagree')
  expect(() => parse({ ...manifest, upstream: '1.4.322' })).toThrow('tag and manifest disagree')
  expect(() => parse({ ...manifest, version: '2027.3.17' })).toThrow('tag and manifest disagree')
  expect(() => parse({ ...manifest, version: '2026.2.17' })).toThrow('tag and manifest disagree')
  for (const tag of [
    'v2027.2.17',
    'v2027.2.09.2.orca.1.4.323',
    'v2027.02.9.2.orca.1.4.323',
    'v2027.02.29.2.orca.1.4.323',
    'v2027.02.09.0.orca.1.4.323',
    'v2027.02.09.02.orca.1.4.323',
    'v2027.02.09.2.orca.1.4.323-rc.1'
  ]) {
    expect(() => parse({ ...manifest, tag }, tag)).toThrow('tag and manifest disagree')
  }
})

it('rejects ambiguous installers and wrong CPUs', () => {
  expect(() => parseForkManifest(manifest, manifest.tag, 'darwin', 'arm64')).toThrow(
    'No unique fork installer'
  )
  expect(() =>
    parseForkManifest(
      { ...manifest, files: [intel, { ...intel, size: 22 }] },
      manifest.tag,
      'darwin',
      'x64'
    )
  ).toThrow('No unique fork installer')
})

it('keeps the dated feed and changelog while comparing Linux metadata with the monthly revision', async () => {
  const image = { ...intel, name: 'orca-linux.AppImage' }
  const release = forkReleaseSchema.parse({
    tag_name: 'v2027.02.09.2.orca.1.4.323',
    draft: false,
    prerelease: false,
    name: null,
    published_at: '2027-02-10T00:05:00Z',
    assets: [{ name: 'fork-release.json' }, { name: 'latest-linux.yml' }, { name: image.name }]
  })
  const result = await resolveForkRelease(release, 'linux', 'x64', async (url) => {
    if (
      url ===
      'https://github.com/evanq123/orca-extended/releases/download/v2027.02.09.2.orca.1.4.323/fork-release.json'
    ) {
      return { ...manifest, files: [image] }
    }
    throw new Error('Unknown manifest URL')
  })
  expect(result).toMatchObject({
    build: {
      version: '2027.2.17',
      tag: 'v2027.02.09.2.orca.1.4.323',
      releaseUrl:
        'https://github.com/evanq123/orca-extended/releases/tag/v2027.02.09.2.orca.1.4.323',
      installerUrl:
        'https://github.com/evanq123/orca-extended/releases/download/v2027.02.09.2.orca.1.4.323/orca-linux.AppImage'
    }
  })
  if (!result) {
    throw new Error('Missing release')
  }
  const { build } = result
  const notes = await fetchChangelog(build.version, '2027.2.16', build.tag)
  expect(notes?.release.releaseNotesUrl).toBe(
    'https://github.com/evanq123/orca-extended/releases/tag/v2027.02.09.2.orca.1.4.323'
  )
  expect(getReleaseNotesUrlForVersion(build.version)).toBe(
    'https://github.com/evanq123/orca-extended/releases'
  )
  const metadata = {
    version: '2027.2.17',
    vendor: { daemonProtocolVersion: 75 },
    path: image.name,
    sha512: image.sha512,
    files: [{ url: image.name, size: image.size, sha512: image.sha512 }]
  }
  expect(matchesNativeAsset(metadata, result.manifest)).toBe(true)
  expect(matchesNativeAsset({ ...metadata, version: '2027.2.2' }, result.manifest)).toBe(false)
})

it('binds native Apple silicon updates to the ZIP and keeps the DMG for manual installs', async () => {
  const dmg = { ...intel, name: 'orca-macos-arm64.dmg' }
  const zip = { ...intel, name: 'orca-macos-arm64.zip', size: 421 }
  const release = {
    tag_name: manifest.tag,
    name: null,
    published_at: '2027-02-09T12:00:00Z',
    draft: false,
    prerelease: false,
    assets: [dmg, intel, { name: 'fork-release.json' }]
  }
  const load = async () => ({ ...manifest, files: [intel, dmg] })
  const legacy = await resolveForkRelease(release, 'darwin', 'arm64', load)
  expect(legacy?.manifest.nativeAsset).toBeNull()
  const current = { ...release, assets: [...release.assets, zip, { name: 'latest-mac.yml' }] }
  const withZip = async () => ({ ...manifest, files: [intel, dmg, zip] })
  await expect(resolveForkRelease(current, 'darwin', 'arm64', load)).rejects.toThrow('Incomplete')
  await expect(resolveForkRelease(release, 'darwin', 'arm64', withZip)).rejects.toThrow(
    'Incomplete'
  )
  const x64 = await resolveForkRelease(current, 'darwin', 'x64', withZip)
  expect(x64?.manifest.nativeAsset).toBeNull()
  const result = await resolveForkRelease(current, 'darwin', 'arm64', withZip)
  if (!result) {
    throw new Error('Missing update')
  }
  expect(result.build.installerUrl).toMatch(/orca-macos-arm64\.dmg$/)
  const feed = {
    version: manifest.version,
    vendor: { daemonProtocolVersion: 75 },
    path: zip.name,
    sha512: zip.sha512,
    files: [{ url: zip.name, size: 421, sha512: zip.sha512 }]
  }
  expect(matchesNativeAsset(feed, result.manifest)).toBe(true)
  expect(
    matchesNativeAsset({ ...feed, files: [{ ...feed.files[0], url: dmg.name }] }, result.manifest)
  ).toBe(false)
  expect(matchesNativeAsset({ ...feed, sha512: 'wrong' }, result.manifest)).toBe(false)
})
