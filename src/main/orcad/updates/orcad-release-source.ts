import {
  isPrereleaseAppVersion,
  isValidAppVersion
} from '#shared/app-lifecycle/identity/app-version'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseBytesWithinLimit
} from '#shared/network/fetch-response-body'
import { FORK_RELEASES, parseForkTag } from '#shared/updater/fork-release'
import { parseForkIdentity } from '../../updater/releases/fork-manifest'
import { findForkServerTag } from './orcad-fork-release'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import { updaterFailureText } from '#shared/updater/updater-failure-copy'
import { GITHUB_RELEASE_STORAGE_HOSTS } from '../../updater/releases/github-release-storage-hosts'

export const ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV = 'ORCA_TEST_ORCAD_UPDATE_RELEASE_BASE_URL'

const DEFAULT_RELEASES_BASE_URL = FORK_RELEASES
const CHECKSUMS_FILENAME = 'orca-server-sha256sums.txt'
const MAX_CHECKSUMS_BYTES = 64 * 1024
const MAX_REDIRECT_HOPS = 10
const FETCH_TIMEOUT_MS = 60_000

const SAFE_TAG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/
const GITHUB_RELEASE_HOSTS = new Set(['github.com', ...GITHUB_RELEASE_STORAGE_HOSTS])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export type LinuxServerArch = 'x64' | 'arm64'

export type OrcadReleaseTarget = {
  tag: string
  version: string
  assetName: string
  tarballUrl: string
  expectedSha256: string
}

/** Version alone is not identity: a tag can be republished, and two releases can list one checksum. */
export function isSameOrcadRelease(
  staged: OrcadReleaseTarget,
  checked: OrcadReleaseTarget
): boolean {
  return (
    staged.tag === checked.tag &&
    staged.version === checked.version &&
    staged.assetName === checked.assetName &&
    staged.tarballUrl === checked.tarballUrl &&
    staged.expectedSha256 === checked.expectedSha256
  )
}

/**
 * Whether a staged build still answers a check, so the next download need not stage it again:
 * only the same published archive, still in its slot. A slot that cannot be probed does not stand.
 */
export async function stagedOrcadReleaseStands(
  staged: { release: OrcadReleaseTarget; remoteDir: string } | null,
  checked: OrcadReleaseTarget,
  isSlotComplete: (remoteDir: string) => Promise<boolean>
): Promise<boolean> {
  return (
    staged !== null &&
    isSameOrcadRelease(staged.release, checked) &&
    (await isSlotComplete(staged.remoteDir).catch(() => false))
  )
}

type OrcadReleaseResolution =
  | { available: true; release: OrcadReleaseTarget }
  | { available: false; reason: 'not-published' | 'asset-missing' | 'non-stable-latest' }

export function orcadLinuxServerAssetName(arch: LinuxServerArch): string {
  return `orca-server-linux-${arch}.tar.gz`
}

function hasIsolatedProfile(): boolean {
  return Boolean(process.env.ORCA_E2E_USER_DATA_DIR?.trim())
}

function assertVerifiedReleaseUrl(url: URL, fixtureOrigin?: string): void {
  const allowed = fixtureOrigin
    ? hasIsolatedProfile() &&
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      LOOPBACK_HOSTS.has(url.hostname) &&
      url.origin === fixtureOrigin
    : url.protocol === 'https:' && !url.port && GITHUB_RELEASE_HOSTS.has(url.hostname)
  if (
    !fixtureOrigin &&
    url.hostname === 'github.com' &&
    !url.href.startsWith(`${FORK_RELEASES}/`)
  ) {
    throw new Error('Expected a trusted GitHub release URL within the fork')
  }
  if (!allowed || url.username || url.password) {
    throw new Error(
      `Refusing release URL (${url.protocol}//${url.host}): expected ${fixtureOrigin ? 'the isolated loopback fixture origin' : 'a trusted GitHub HTTPS release host'}.`
    )
  }
}

export function resolveOrcadReleaseBaseUrl(override?: string): {
  baseUrl: string
  fixtureOrigin?: string
} {
  const trimmed = hasIsolatedProfile()
    ? (override ?? process.env[ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV])?.trim()
    : undefined
  if (trimmed) {
    const parsed = new URL(trimmed)
    assertVerifiedReleaseUrl(parsed, parsed.origin)
    return {
      baseUrl: parsed.toString().replace(/\/+$/, ''),
      fixtureOrigin: parsed.origin
    }
  }
  return { baseUrl: DEFAULT_RELEASES_BASE_URL }
}

/** A dropped connection says "terminated" or "fetch failed"; the person updating gets words, the log the cause. */
export function releaseConnectionLost(cause: unknown): Error {
  console.warn('[orcad] Lost the connection to the release server:', cause)
  return new Error(updaterFailureText('updateServerUnreachable'), { cause })
}

export async function fetchWithVerifiedRedirects(
  initialUrl: string,
  options: {
    method?: 'GET' | 'HEAD'
    fixtureOrigin?: string
    signal?: AbortSignal
    headersTimeoutOnly?: boolean
    timeoutMs?: number
    fetcher?: typeof fetch
  }
): Promise<{ response: Response; finalUrl: string }> {
  const fetcher = options.fetcher ?? fetch
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  let current = new URL(initialUrl)

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    assertVerifiedReleaseUrl(current, options.fixtureOrigin)
    const hopController = options.headersTimeoutOnly ? new AbortController() : null
    const timeoutSignal = hopController?.signal ?? AbortSignal.timeout(timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
    signal.throwIfAborted()
    const hopTimer = hopController
      ? setTimeout(
          () => hopController.abort(new Error(`Release request timed out after ${timeoutMs}ms.`)),
          timeoutMs
        )
      : null
    let response: Response
    try {
      response = await fetcher(current.toString(), {
        method,
        redirect: 'manual',
        signal
      })
    } catch (error) {
      options.signal?.throwIfAborted()
      throw releaseConnectionLost(error)
    } finally {
      if (hopTimer) {
        clearTimeout(hopTimer)
      }
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined)
      signal.throwIfAborted()
      const location = response.headers.get('location')
      if (!location) {
        throw new Error(`Release server returned redirect ${response.status} without Location.`)
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(`Release request exceeded ${MAX_REDIRECT_HOPS} redirects.`)
      }
      current = new URL(location, current)
      continue
    }
    return { response, finalUrl: current.toString() }
  }
  throw new Error(`Release request exceeded ${MAX_REDIRECT_HOPS} redirects.`)
}

export function parseOrcadSha256Sums(text: string, assetName: string): string | null {
  const matches = new Set<string>()
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const parsed = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!parsed) {
      continue
    }
    const digest = parsed[1].toLowerCase()
    const file = parsed[2].trim().replace(/^\.\//, '')
    if (file === assetName) {
      matches.add(digest)
    }
  }
  if (matches.size === 0) {
    return null
  }
  if (matches.size > 1) {
    throw new Error(
      `Conflicting SHA-256 checksums found for ${assetName} in ${CHECKSUMS_FILENAME}.`
    )
  }
  return [...matches][0]
}

function releaseTagVersion(tag: string): string {
  if (!SAFE_TAG_PATTERN.test(tag) || tag.includes('..')) {
    throw new Error(`Invalid release tag: ${JSON.stringify(tag)}`)
  }
  if (!isValidAppVersion(tag)) {
    throw new Error(`Release tag ${JSON.stringify(tag)} is not a valid app version.`)
  }
  return normalizeTagToVersion(tag)
}

async function resolveLatestStableTag(
  baseUrl: string,
  fixtureOrigin: string | undefined,
  signal: AbortSignal | undefined,
  fetcher?: typeof fetch
): Promise<string | null> {
  const { response, finalUrl } = await fetchWithVerifiedRedirects(`${baseUrl}/latest`, {
    method: 'HEAD',
    fixtureOrigin,
    signal,
    fetcher
  })
  await response.body?.cancel().catch(() => undefined)
  signal?.throwIfAborted()
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(`Failed to resolve latest release (HTTP ${response.status}).`)
  }
  const tagRoot = new URL(`${baseUrl}/tag/`)
  const final = new URL(finalUrl)
  const encodedTag = final.pathname.slice(tagRoot.pathname.length)
  if (
    final.origin !== tagRoot.origin ||
    !final.pathname.startsWith(tagRoot.pathname) ||
    !encodedTag ||
    encodedTag.includes('/')
  ) {
    throw new Error(`Latest release redirect did not name a tag (${finalUrl}).`)
  }
  const tag = decodeURIComponent(encodedTag)
  return tag
}

type ServerReleaseOptions = {
  arch: LinuxServerArch
  targetTag?: string
  baseUrlOverride?: string
  signal?: AbortSignal
  fetcher?: typeof fetch
}

async function serverIdentity(
  options: ServerReleaseOptions,
  tag: string,
  assetName: string,
  downloadBase: string
): Promise<
  | Exclude<OrcadReleaseResolution, { available: true }>
  | { available: true; version: string; sha256: string }
> {
  const { response } = await fetchWithVerifiedRedirects(
    `${downloadBase}/fork-release.json`,
    options
  )
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404) {
      return { available: false, reason: 'not-published' }
    }
    throw new Error(`Failed to fetch fork manifest (HTTP ${response.status}).`)
  }
  const bytes = await readFetchResponseBytesWithinLimit(response, MAX_CHECKSUMS_BYTES)
  const manifest = parseForkIdentity(JSON.parse(new TextDecoder().decode(bytes)), tag)
  const { version } = manifest
  const pin = options.targetTag?.trim()
  if (pin && pin !== tag && normalizeTagToVersion(pin) !== version) {
    throw new Error('Server pin and manifest disagree')
  }
  const files = manifest.files.filter((file) => file.name === assetName)
  if (files.length === 0) {
    return { available: false, reason: 'asset-missing' }
  }
  if (files.length !== 1 || !files[0].sha256) {
    throw new Error('Missing or ambiguous server digest')
  }
  return { available: true, version, sha256: files[0].sha256 }
}

export async function resolveOrcadReleaseTarget(
  options: ServerReleaseOptions
): Promise<OrcadReleaseResolution> {
  options.signal?.throwIfAborted()
  const { baseUrl, fixtureOrigin } = resolveOrcadReleaseBaseUrl(options.baseUrlOverride)
  let tag: string
  let version: string
  if (options.targetTag) {
    tag = options.targetTag.trim()
    if (!fixtureOrigin && !parseForkTag(tag)) {
      const pin = releaseTagVersion(tag)
      const dated = await findForkServerTag(pin, options.fetcher ?? fetch, options.signal)
      if (!dated) {
        return { available: false, reason: 'not-published' }
      }
      tag = dated
    }
  } else {
    const latest = await resolveLatestStableTag(
      baseUrl,
      fixtureOrigin,
      options.signal,
      options.fetcher
    )
    if (!latest) {
      return { available: false, reason: 'not-published' }
    }
    tag = latest
  }

  const assetName = orcadLinuxServerAssetName(options.arch)
  const downloadBase = `${baseUrl}/download/${encodeURIComponent(tag)}`
  let boundSha: string | undefined
  if (parseForkTag(tag)) {
    const identity = await serverIdentity(options, tag, assetName, downloadBase)
    if (!identity.available) {
      return identity
    }
    version = identity.version
    boundSha = identity.sha256
  } else {
    if (!fixtureOrigin) {
      return { available: false, reason: 'non-stable-latest' }
    }
    version = releaseTagVersion(tag)
    if (!options.targetTag && isPrereleaseAppVersion(version)) {
      return { available: false, reason: 'non-stable-latest' }
    }
  }
  const checksumsUrl = `${downloadBase}/${CHECKSUMS_FILENAME}`
  const { response } = await fetchWithVerifiedRedirects(checksumsUrl, {
    method: 'GET',
    fixtureOrigin,
    signal: options.signal,
    fetcher: options.fetcher
  })
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    options.signal?.throwIfAborted()
    return { available: false, reason: 'not-published' }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Failed to fetch ${CHECKSUMS_FILENAME} (HTTP ${response.status}).`)
  }
  const bytes = await readFetchResponseBytesWithinLimit(response, MAX_CHECKSUMS_BYTES).catch(
    (error: unknown) => {
      options.signal?.throwIfAborted()
      throw error instanceof FetchResponseBodyTooLargeError ? error : releaseConnectionLost(error)
    }
  )
  options.signal?.throwIfAborted()
  const text = new TextDecoder().decode(bytes)
  const expectedSha256 = parseOrcadSha256Sums(text, assetName)
  if (
    boundSha &&
    (boundSha !== expectedSha256 ||
      text !== `# Orca ${version} ${tag}\n${boundSha}  ${assetName}\n`)
  ) {
    throw new Error('Server checksum and fork manifest disagree')
  }
  if (!expectedSha256) {
    return { available: false, reason: 'asset-missing' }
  }
  return {
    available: true,
    release: {
      tag,
      version,
      assetName,
      tarballUrl: `${downloadBase}/${assetName}`,
      expectedSha256
    }
  }
}
