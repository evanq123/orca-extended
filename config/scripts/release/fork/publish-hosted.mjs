import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import {
  FORK_REPO,
  forkAssetName,
  forkDownloadFeed
} from '../../../../src/shared/updater/fork-release.ts'
import { api, checkDraft } from './prepare.mjs'

const {
  TAG,
  SOURCE_SHA,
  PR,
  GITHUB_RUN_ID,
  DRAFT_ID,
  ORCA_LOCAL_BUILD_VERSION: version
} = process.env
assert.equal(process.env.PUBLISH_HOSTED, 'true')
assert.match(GITHUB_RUN_ID, /^[1-9]\d*$/)
const installers = ['linux', 'win32', 'darwin'].map((os) => forkAssetName(os, 'x64'))
const feed = 'latest-linux.yml'
const server = 'orca-server-linux-x64.tar.gz'
const serverSums = 'orca-server-sha256sums.txt'
const builds = [...installers, feed, server, serverSums, 'install-orca-server.sh']
const complete = [...builds, 'fork-release.json', 'SHA512SUMS']
const endpoint = `/releases/${DRAFT_ID}`
const draft = api(endpoint)
checkDraft(draft)
const { daemonProtocolVersion } = JSON.parse(
  readFileSync(
    'src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json',
    'utf8'
  )
)
const { version: upstream } = JSON.parse(readFileSync('package.json', 'utf8'))

function inventory(release, expected) {
  assert.deepEqual(release.assets.map((a) => a.name).sort(), [...expected].sort())
  const entries = new Map()
  for (const asset of release.assets) {
    assert.equal(asset.state, 'uploaded')
    assert.equal(asset.uploader.login, 'github-actions[bot]')
    assert.ok(Number.isSafeInteger(asset.id) && asset.size > 0 && asset.size < 2 ** 31)
    assert.match(asset.digest, /^sha256:[0-9a-f]{64}$/)
    assert.ok(!entries.has(asset.name))
    entries.set(asset.name, asset)
  }
  return entries
}

async function download(asset, isPublic) {
  const url = isPublic
    ? `${forkDownloadFeed(TAG)}/${asset.name}`
    : `https://api.github.com/repos/${FORK_REPO}/releases/assets/${asset.id}`
  const headers = isPublic
    ? {}
    : { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/octet-stream' }
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(300_000) })
  assert.equal(response.status, 200, asset.name)
  const github = createHash('sha256')
  const digest = createHash('sha512')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    assert.ok(size <= asset.size)
    github.update(chunk)
    digest.update(chunk)
    if (asset.name === feed || asset.name === serverSums) {
      assert.ok(size < 1024 * 1024)
      chunks.push(chunk)
    }
  }
  assert.equal(size, asset.size)
  assert.equal(`sha256:${github.digest('hex')}`, asset.digest)
  console.log(isPublic ? 'Verified public download' : 'Verified draft download', asset.name, size)
  return { bytes: Buffer.concat(chunks), hash: digest.digest() }
}

// Failed-job retries can reuse a previous successful build in the same run.
const jobs = api(`/actions/runs/${GITHUB_RUN_ID}/jobs?filter=all&per_page=100`).jobs
const assets = inventory(
  draft,
  draft.assets.map((a) => a.name).filter((name) => complete.includes(name))
)
const files = []
let sums = ''
for (const name of builds) {
  const asset = assets.get(name)
  assert.ok(asset, `Missing ${name}`)
  const jobName = `Build ${installers.includes(name) ? name : installers[0]}`
  assert.ok(
    jobs.some(
      (job) =>
        job.name === jobName &&
        job.head_sha === SOURCE_SHA &&
        job.conclusion === 'success' &&
        job.started_at <= asset.created_at &&
        asset.created_at <= job.completed_at &&
        job.steps.some(
          (s) =>
            s.name === 'Upload checked files to the coordinator draft' && s.conclusion === 'success'
        )
    ),
    `No matching successful build for ${name}`
  )
  const { bytes, hash } = await download(asset, false)
  const sha512 = hash.toString('base64')
  sums += `${hash.toString('hex')}  ${name}\n`
  if (name !== feed) {
    if (name === serverSums) {
      const digest = assets.get(server).digest.slice(7)
      assert.equal(bytes.toString(), `# Orca ${version} ${TAG}\n${digest}  ${server}\n`)
    }
    files.push({
      name,
      size: asset.size,
      sha512,
      ...(name === server ? { sha256: asset.digest.slice(7) } : {})
    })
  } else {
    const metadata = JSON.parse(bytes)
    assert.equal(metadata.version, version)
    assert.equal(metadata.vendor.daemonProtocolVersion, daemonProtocolVersion)
    assert.equal(metadata.path, files[0].name)
    assert.equal(metadata.sha512, files[0].sha512)
    assert.equal(metadata.files.length, 1)
    const { url, size, sha512: linuxHash } = metadata.files[0]
    assert.deepEqual({ name: url, size, sha512: linuxHash }, files[0])
  }
}
const manifest = { tag: TAG, version, upstream, commit: SOURCE_SHA, daemonProtocolVersion, files }
const generated = {
  'fork-release.json': `${JSON.stringify(manifest, null, 2)}\n`,
  SHA512SUMS: sums
}
for (const [name, data] of Object.entries(generated)) {
  if (!assets.has(name)) {
    checkDraft(api(endpoint))
    writeFileSync(name, data, { flag: 'wx' })
    execFileSync('gh', ['release', 'upload', TAG, name, '--repo', FORK_REPO], { stdio: 'inherit' })
  }
}
const ready = api(endpoint)
checkDraft(ready)
assert.equal(ready.body, draft.body)
const checked = inventory(ready, complete)
for (const [name, asset] of assets) {
  assert.equal(checked.get(name).id, asset.id)
  assert.equal(checked.get(name).digest, asset.digest)
}
for (const [name, data] of Object.entries(generated)) {
  const asset = checked.get(name)
  assert.equal(asset.digest, `sha256:${createHash('sha256').update(data).digest('hex')}`)
  await download(asset, false)
}
const previous = api('/releases/latest')
const title = /^Orca (\d+\.\d+\.\d+) \(/.exec(previous.name)
assert.ok(title && version.localeCompare(title[1], 'en', { numeric: true }) > 0)
assert.notEqual(previous.target_commitish, SOURCE_SHA)
const finalDraft = api(endpoint)
checkDraft(finalDraft)
assert.equal(finalDraft.body, ready.body)
for (const [name, asset] of inventory(finalDraft, complete)) {
  assert.equal(asset.id, checked.get(name).id)
  assert.equal(asset.digest, checked.get(name).digest)
}
api(endpoint, '--method', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=true')
const live = api('/releases/latest')
assert.equal(live.id, ready.id)
assert.equal(live.draft, false)
assert.equal(live.prerelease, false)
assert.equal(live.tag_name, TAG)
assert.equal(live.target_commitish, SOURCE_SHA)
assert.equal(api(`/git/ref/tags/${TAG}`).object.sha, SOURCE_SHA)
for (const [name, asset] of inventory(live, complete)) {
  assert.equal(asset.id, checked.get(name).id)
  assert.equal(asset.digest, checked.get(name).digest)
  await download(asset, true)
}
console.log('Published and verified', TAG, 'PR', PR)
