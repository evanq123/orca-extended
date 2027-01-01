import { FORK_REPO, FORK_VERSION, parseForkTag } from '#shared/updater/fork-release'

// The title indexes a monthly version. The downloaded manifest is still authoritative.
export function forkServerListing(item: unknown) {
  if (
    !item ||
    typeof item !== 'object' ||
    !('tag_name' in item) ||
    typeof item.tag_name !== 'string' ||
    !('name' in item) ||
    typeof item.name !== 'string' ||
    ('draft' in item && item.draft) ||
    ('prerelease' in item && item.prerelease)
  ) {
    return null
  }
  const tag = item.tag_name
  const date = parseForkTag(tag)
  const version = /^Orca ([0-9.]+) \(/.exec(item.name)?.[1]
  if (
    !date ||
    !version ||
    !FORK_VERSION.test(version) ||
    !version.startsWith(`${date.year}.${date.month}.`) ||
    !item.name.startsWith(`Orca ${version} (${tag}, PR #`)
  ) {
    return null
  }
  return { tag, version }
}

export async function findForkServerTag(
  version: string,
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
  signal?: AbortSignal
) {
  if (!FORK_VERSION.test(version)) {
    return null
  }
  for (let page = 1; page <= 6; page++) {
    const timeout = AbortSignal.timeout(8000)
    const response = await fetcher(
      `https://api.github.com/repos/${FORK_REPO}/releases?per_page=50&page=${page}`,
      {
        redirect: 'error',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Orca' }
      }
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Could not resolve the pinned server release')
    }
    const items: unknown = await response.json()
    if (!Array.isArray(items)) {
      throw new Error('Invalid server release list')
    }
    const matches = items.map(forkServerListing).filter((entry) => entry?.version === version)
    if (matches.length > 1) {
      throw new Error('Ambiguous server release')
    }
    if (matches[0]) {
      return matches[0].tag
    }
    if (items.length < 50) {
      break
    }
  }
  return null
}
