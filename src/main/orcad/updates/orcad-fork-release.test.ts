import { expect, it } from 'vitest'
import { FORK_RELEASES, FORK_REPO } from '#shared/updater/fork-release'
import { serverUpdatesItself } from '#shared/settings/host-owned-settings'
import { resolveOrcadReleaseTarget } from './orcad-release-source'
import { fetchNewestAgedOrcadRelease } from './orcad-release-age-policy'

const tag = 'v2027.01.01.2.orca.1.4.329'
const version = '2027.1.9'
const name = 'orca-server-linux-x64.tar.gz'
const sha256 = 'a'.repeat(64)
const file = { name, size: 100, sha256, sha512: `${'A'.repeat(86)}==` }
const manifest = {
  tag,
  version,
  upstream: '1.4.329',
  daemonProtocolVersion: 77,
  commit: 'f'.repeat(40),
  files: [file]
}
const listing = {
  tag_name: tag,
  name: `Orca ${version} (${tag}, PR #7)`,
  published_at: '2020-01-01T00:00:00Z'
}
const sums = `# Orca ${version} ${tag}\n${sha256}  ${name}\n`
function fixture(doc: unknown = manifest, checksums = sums): typeof fetch {
  return async (input) => {
    const url = String(input)
    if (url === `${FORK_RELEASES}/latest`) {
      return new Response(null, {
        status: 302,
        headers: { location: `${FORK_RELEASES}/tag/${tag}` }
      })
    }
    if (url === `${FORK_RELEASES}/tag/${tag}`) {
      return new Response(null)
    }
    if (url === `${FORK_RELEASES}/download/${tag}/fork-release.json`) {
      return Response.json(doc)
    }
    if (url === `${FORK_RELEASES}/download/${tag}/orca-server-sha256sums.txt`) {
      return new Response(checksums)
    }
    if (url.startsWith(`https://api.github.com/repos/${FORK_REPO}/releases?`)) {
      return Response.json([listing])
    }
    throw new Error(`Unexpected URL ${url}`)
  }
}
it('uses the monthly version for comparisons and the full tag for downloads including pins and delays', async () => {
  expect(await fetchNewestAgedOrcadRelease(1000, fixture())).toBe(version)
  for (const targetTag of [undefined, `v${version}`, tag]) {
    expect(
      await resolveOrcadReleaseTarget({ arch: 'x64', targetTag, fetcher: fixture() })
    ).toMatchObject({
      available: true,
      release: {
        tag,
        version,
        expectedSha256: sha256,
        tarballUrl: `${FORK_RELEASES}/download/${tag}/${name}`
      }
    })
  }
})
it('keeps older releases without server files unavailable', async () => {
  expect(
    await resolveOrcadReleaseTarget({ arch: 'x64', fetcher: fixture({ ...manifest, files: [] }) })
  ).toEqual({ available: false, reason: 'asset-missing' })
})
it('rejects ambiguous, mismatched and unbound files', async () => {
  for (const fetcher of [
    fixture({ ...manifest, files: [file, file] }),
    fixture({ ...manifest, tag: 'v1.4.329' }),
    fixture(manifest, sums.replace(sha256, 'f'.repeat(64))),
    fixture(manifest, sums + sums)
  ]) {
    await expect(resolveOrcadReleaseTarget({ arch: 'x64', fetcher })).rejects.toThrow()
  }
})
it('enables automatic installs separately from desktop notifications and preserves opt-outs', () => {
  expect(serverUpdatesItself({})).toBe(true)
  expect(serverUpdatesItself({ automaticUpdateMode: 'notify', automaticUpdates: false })).toBe(true)
  expect(serverUpdatesItself({ automaticUpdates: false })).toBe(false)
  expect(serverUpdatesItself({ automaticUpdateMode: 'off' })).toBe(false)
  expect(serverUpdatesItself({ automaticUpdateMode: 'auto', serverAutomaticUpdates: false })).toBe(
    false
  )
})
