import assert from 'node:assert/strict'
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { forkAssetName } from '../../../../src/shared/updater/fork-release.ts'
import { validateIdentity } from './identity.mjs'

const { ORCA_LOCAL_BUILD_VERSION: version, GITHUB_SHA: commit, TAG } = process.env
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
validateIdentity(TAG, version, commit, json('package.json').version)
const { daemonProtocolVersion } = json(
  'src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json'
)
const [dir, mode] = process.argv.slice(2)
assert.equal(mode, 'build')
const name = forkAssetName(process.platform, process.arch)
assert.ok(name)
if (process.env.ASSET) {
  assert.equal(name, process.env.ASSET)
}
const path = join(dir, name)
const size = statSync(path).size
assert.ok(size > 0 && size < 2 ** 31)
const hash = createHash('sha512')
for await (const chunk of createReadStream(path)) {
  hash.update(chunk)
}
const asset = { name, size, sha512: hash.digest('base64') }
const native = 'latest-linux.yml'
if (name === forkAssetName('linux', 'x64')) {
  const { parse } = await import('yaml')
  const doc = parse(readFileSync(join(dir, native), 'utf8'))
  assert.equal(doc.version, version)
  assert.equal(doc.vendor.daemonProtocolVersion, daemonProtocolVersion)
  assert.equal(doc.path, name)
  assert.equal(doc.sha512, asset.sha512)
  assert.equal(doc.files.length, 1)
  assert.equal(doc.files[0].url, name)
  assert.equal(doc.files[0].sha512, asset.sha512)
  assert.equal(doc.files[0].size, asset.size)
  // JSON is also YAML. Keep the independent coordinator's parser dependency-free.
  writeFileSync(join(dir, native), `${JSON.stringify(doc, null, 2)}\n`)
}
console.log(asset)
