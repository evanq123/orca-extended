import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { FORK_REPO } from '../../../../src/shared/updater/fork-release.ts'
import { validateIdentity } from './identity.mjs'

const { GITHUB_REPOSITORY, GITHUB_SHA, SOURCE_SHA, TAG, ORCA_LOCAL_BUILD_VERSION, PR, DRAFT_ID } =
  process.env
assert.equal(GITHUB_REPOSITORY, FORK_REPO)
assert.match(PR, /^[1-9]\d*$/)
assert.match(SOURCE_SHA, /^[0-9a-f]{40}$/)
export const api = (path, ...flags) =>
  JSON.parse(
    execFileSync('gh', ['api', `repos/${FORK_REPO}${path}`, ...flags], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    })
  )
const repo = api('')
assert.equal(repo.visibility, 'public')
assert.equal(repo.default_branch, 'fork/stable')
const pr = api(`/pulls/${PR}`)
assert.equal(pr.base.repo.full_name, FORK_REPO)
assert.equal(pr.base.ref, repo.default_branch)
assert.equal(pr.head.repo.full_name, FORK_REPO)
assert.match(pr.head.ref, /^release\/.+/)
assert.equal(pr.merged, true)
assert.equal(pr.merged_by.login, repo.owner.login)
assert.equal(pr.merge_commit_sha, SOURCE_SHA)
let labeled = false
let approved = false
for (const event of api(`/issues/${PR}/events?per_page=100`, '--paginate', '--slurp').flat()) {
  if (event.event === 'merged') {
    approved = labeled && event.commit_id === SOURCE_SHA && event.actor.login === repo.owner.login
    break
  }
  if (event.label?.name === 'release' && ['labeled', 'unlabeled'].includes(event.event)) {
    labeled = event.event === 'labeled'
  }
}
assert.ok(approved, 'Expected the release label at owner merge')
if (SOURCE_SHA !== GITHUB_SHA) {
  assert.equal(api(`/compare/${SOURCE_SHA}...${GITHUB_SHA}?per_page=1`).status, 'ahead')
}
const pkg = api(
  `/contents/package.json?ref=${SOURCE_SHA}`,
  '-H',
  'Accept: application/vnd.github.raw+json'
)
validateIdentity(TAG, ORCA_LOCAL_BUILD_VERSION, SOURCE_SHA, pkg.version)
const hosted = process.env.PUBLISH_HOSTED === 'true'
export function checkDraft(draft) {
  assert.match(DRAFT_ID, /^[1-9]\d*$/)
  assert.equal(String(draft.id), DRAFT_ID)
  assert.equal(draft.draft, true)
  assert.equal(draft.prerelease, false)
  assert.equal(draft.tag_name, TAG)
  assert.equal(draft.target_commitish, SOURCE_SHA)
  assert.equal(draft.name, `Orca ${ORCA_LOCAL_BUILD_VERSION} (${TAG}, PR #${PR})`)
  assert.equal((draft.body ?? '').startsWith('**Hosted x64 release.**'), hosted)
  if (hosted) {
    assert.equal(draft.author.login, repo.owner.login)
    assert.equal(SOURCE_SHA, GITHUB_SHA)
    assert.equal(api('/branches/fork%2Fstable').commit.sha, SOURCE_SHA)
    assert.equal(api(`/git/matching-refs/tags/${TAG}`).length, 0)
  }
}
if (hosted || DRAFT_ID) {
  assert.match(DRAFT_ID, /^[1-9]\d*$/)
  checkDraft(api(`/releases/${DRAFT_ID}`))
}
