import assert from 'node:assert/strict'
import { FORK_VERSION, parseForkTag } from '../../../../src/shared/updater/fork-release.ts'

export function validateIdentity(tag, version, commit, upstream) {
  assert.match(commit, /^[0-9a-f]{40}$/)
  assert.match(version, FORK_VERSION)
  const parsed = parseForkTag(tag)
  assert.ok(parsed && parsed.upstream === upstream)
  assert.ok(version.startsWith(`${parsed.year}.${parsed.month}.`))
  const [year, month, revision] = version.split('.').map(Number)
  assert.ok(year > 2026 || (year === 2026 && month === 12 && revision > 3))
}
