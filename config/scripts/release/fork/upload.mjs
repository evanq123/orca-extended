import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const { ASSET, GITHUB_REPOSITORY, DRAFT_ID, SOURCE_SHA, TAG } = process.env
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' })
function assets() {
  const draft = JSON.parse(gh('api', `repos/${GITHUB_REPOSITORY}/releases/${DRAFT_ID}`))
  assert.equal(draft.draft, true)
  assert.equal(draft.prerelease, false)
  assert.equal(draft.target_commitish, SOURCE_SHA)
  assert.equal(draft.tag_name, TAG)
  return draft.assets
}
for (const name of process.platform === 'linux'
  ? [
      ASSET,
      'latest-linux.yml',
      'orca-server-linux-x64.tar.gz',
      'orca-server-sha256sums.txt',
      'install-orca-server.sh'
    ]
  : [ASSET]) {
  const path = join('dist', name)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  const digest = `sha256:${hash.digest('hex')}`
  if (!assets().some((item) => item.name === name)) {
    gh('release', 'upload', TAG, path, '--repo', GITHUB_REPOSITORY)
  }
  const remote = assets().filter((item) => item.name === name)
  assert.equal(remote.length, 1)
  assert.equal(remote[0].state, 'uploaded')
  assert.equal(remote[0].size, statSync(path).size)
  assert.equal(remote[0].digest, digest)
}
