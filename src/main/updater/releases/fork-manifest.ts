import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import {
  FORK_VERSION,
  forkAssetName,
  forkDownloadFeed,
  forkReleaseUrl,
  parseForkTag
} from '../../../shared/updater/fork-release'
import type { ReleaseBuild } from '../../../shared/updater/release-channel'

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
          sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
        })
      )
      .max(12)
  })
)

export function parseForkManifest(value: unknown, tag: string, platform: string, arch: string) {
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
  const name = forkAssetName(platform, arch)
  const matches = manifest.files.filter((file) => file.name === name)
  if (!name || matches.length !== 1) {
    throw new Error('No unique fork installer for this system')
  }
  return { ...manifest, asset: matches[0] }
}

export type ForkManifest = ReturnType<typeof parseForkManifest>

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
