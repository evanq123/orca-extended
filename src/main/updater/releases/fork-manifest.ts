import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { z } from 'zod'
import {
  FORK_VERSION,
  forkAssetName,
  forkDownloadFeed,
  forkReleaseUrl,
  parseForkTag
} from '#shared/updater/fork-release'
import type { ReleaseBuild } from '#shared/updater/release-channel'

export const forkReleaseSchema = lazyZodSchema(() =>
  z.object({
    tag_name: z.string(),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable(),
    name: z.string().nullable(),
    assets: z.array(z.object({ name: z.string() }))
  })
)

const macUpdateZip = 'orca-macos-arm64.zip'
const manifestSchema = lazyZodSchema(() =>
  z.object({
    tag: z.string(),
    version: z.string().regex(FORK_VERSION),
    upstream: z.string().regex(/^\d+\.\d+\.\d+$/),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    daemonProtocolVersion: z.number().int().positive(),
    files: z
      .array(
        z.object({
          name: z.string(),
          size: z
            .number()
            .int()
            .positive()
            .lt(2 ** 31),
          sha256: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
        })
      )
      .max(12)
  })
)

export function parseForkIdentity(value: unknown, tag: string) {
  const manifest = manifestSchema.parse(value)
  const parsed = parseForkTag(tag)
  if (
    !parsed ||
    manifest.tag !== tag ||
    manifest.upstream !== parsed.upstream ||
    !manifest.version.startsWith(`${parsed.year}.${parsed.month}.`)
  ) {
    throw new Error('Fork tag and manifest disagree')
  }
  return manifest
}

export function parseForkManifest(value: unknown, tag: string, platform: string, arch: string) {
  const manifest = parseForkIdentity(value, tag)
  const name = forkAssetName(platform, arch)
  const matches = manifest.files.filter((file) => file.name === name)
  if (!name || matches.length !== 1) {
    throw new Error('No unique fork installer for this system')
  }
  const macZip =
    platform === 'darwin' && arch === 'arm64'
      ? manifest.files.filter((file) => file.name === macUpdateZip)
      : []
  if (macZip.length > 1) {
    throw new Error('Ambiguous Apple silicon update')
  }
  // Keep the DMG for release browsing and older releases without an update feed.
  const nativeAsset = platform === 'linux' ? matches[0] : (macZip[0] ?? null)
  return { ...manifest, asset: matches[0], nativeAsset }
}

export type ForkManifest = ReturnType<typeof parseForkManifest>

const nativeUpdate = lazyZodSchema(() =>
  z.object({
    version: z.string(),
    vendor: z.object({ daemonProtocolVersion: z.number() }),
    files: z.tuple([z.object({ url: z.string(), size: z.number(), sha512: z.string() })]),
    path: z.string(),
    sha512: z.string()
  })
)

// Both preflight and electron-updater read the YAML. Bind the actual download to the first manifest.
export function matchesNativeAsset(info: unknown, manifest: ForkManifest): boolean {
  const { data } = nativeUpdate.safeParse(info)
  if (!data) {
    return false
  }
  const [file] = data.files
  const asset = manifest.nativeAsset
  if (!asset) {
    return false
  }
  return (
    data.version === manifest.version &&
    data.vendor.daemonProtocolVersion === manifest.daemonProtocolVersion &&
    data.path === asset.name &&
    data.sha512 === asset.sha512 &&
    file.url === asset.name &&
    file.size === asset.size &&
    file.sha512 === asset.sha512
  )
}

export async function resolveForkRelease(
  release: z.infer<typeof forkReleaseSchema>,
  platform: string,
  arch: string,
  loadManifest: (url: string) => Promise<unknown>
): Promise<{ build: ReleaseBuild; manifest: ForkManifest; feed: string } | null> {
  const { tag_name: tag, published_at: publishedAt, name } = release
  const asset = forkAssetName(platform, arch)
  if (
    !asset ||
    !parseForkTag(tag) ||
    release.draft ||
    release.prerelease ||
    !publishedAt ||
    !Number.isFinite(Date.parse(publishedAt))
  ) {
    return null
  }
  const required = [
    asset,
    'fork-release.json',
    ...(platform === 'linux' ? ['latest-linux.yml'] : [])
  ]
  if (!required.every((file) => release.assets.some((item) => item.name === file))) {
    return null
  }
  const feed = forkDownloadFeed(tag)
  const manifest = parseForkManifest(
    await loadManifest(`${feed}/fork-release.json`),
    tag,
    platform,
    arch
  )
  if (platform === 'darwin' && arch === 'arm64') {
    const zip = manifest.nativeAsset
    const advertised = release.assets.filter(
      (item) => item.name === macUpdateZip || item.name === 'latest-mac.yml'
    )
    if (
      (zip || advertised.length) &&
      (!zip ||
        advertised.length !== 2 ||
        !advertised.some((item) => item.name === zip.name) ||
        !advertised.some((item) => item.name === 'latest-mac.yml'))
    ) {
      throw new Error('Incomplete Apple silicon update')
    }
  }
  return {
    manifest,
    feed,
    build: {
      tag,
      version: manifest.version,
      channel: 'stable',
      publishedAt,
      name,
      releaseUrl: forkReleaseUrl(tag),
      installerUrl: `${feed}/${asset}`
    }
  }
}
