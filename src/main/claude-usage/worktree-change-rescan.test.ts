import { rmSync } from 'node:fs'
import { appendFile, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanClaudeUsageFiles } from './scanner'
import { normalizeClaudeUsageSourceFiles } from './persisted-projection-validation'
import { readClaudeUsageSourceCache, writeClaudeUsageSourceCache } from './persisted-source-cache'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import { getUsageWorktreeFingerprint } from '../usage/worktree-attribution/usage-worktree-refs'
import { dashboard } from '../codex-history/dashboard'
import type { ClaudeUsagePersistedFile } from './types'

vi.mock('./transcript-file-discovery', () => ({ listClaudeTranscriptFiles: vi.fn() }))

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-worktree-change-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

const turn = (sessionId: string, id: number, inputTokens: number, outputTokens = 0) =>
  `${JSON.stringify({
    type: 'assistant',
    sessionId,
    timestamp: '2026-10-09T12:00:00.000Z',
    cwd: join(directory, 'wt'),
    requestId: `request-${id}`,
    message: {
      id: `message-${id}`,
      model: 'claude-sonnet-4-6',
      usage: { input_tokens: inputTokens, output_tokens: outputTokens }
    }
  })}\n`

class WorkerStopped extends Error {}

it('backfills a streamed Claude reply once, retaining its owner and repricing later cache and output maxima', async () => {
  const timestamp = '2026-10-09T12:00:00.000Z'
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(timestamp))
  const owner = join(directory, 'b-owner.jsonl')
  const fork = join(directory, 'a-fork.jsonl')
  const cwd = join(directory, 'project')
  const worktrees = [{ path: cwd, repoId: 'r', worktreeId: 'w', displayName: 'Example' }]
  const reply = (output: number, copied = false) =>
    `${JSON.stringify({
      type: 'assistant',
      timestamp,
      cwd,
      sessionId: copied ? 'fork' : 'lead',
      isSidechain: !copied,
      agentId: copied ? undefined : 'helper',
      effort: 'low',
      perTurnEffort: 'high',
      requestId: 'request',
      message: {
        id: 'answer',
        model: 'claude-opus-4-8',
        usage: {
          speed: 'fast',
          input_tokens: copied ? 2 : 5,
          output_tokens: output,
          cache_read_input_tokens: copied ? 11 : 10,
          cache_creation_input_tokens: 20,
          cache_creation: { ephemeral_1h_input_tokens: 4 }
        }
      }
    })}\n`
  const scan = (previous: ClaudeUsagePersistedFile[]) =>
    scanClaudeUsageFiles(worktrees, previous, undefined, [], undefined, undefined, directory)
  const read = () => dashboard(directory, [], { kind: 'read', scope: 'local' }, 'claude')

  // A retained owner sorts after the newly discovered copy. Keep the owner large enough to resume.
  await writeFile(
    owner,
    `${JSON.stringify({ type: 'user', content: 'x'.repeat(16_384) })}\n${reply(1)}`
  )
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner])
  const legacy = await scanClaudeUsageFiles(worktrees)
  await writeFile(fork, reply(8, true))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([fork, owner])
  const first = await scan(legacy.processedFiles)
  expect(read()).toMatchObject({
    days: [
      {
        count: 1,
        session: 'helper',
        root: 'lead',
        agent: 'subagent',
        project: 'Example',
        model: 'claude-opus-4-8',
        effort: 'high',
        tier: 'fast',
        account: null,
        input: 36,
        output: 8,
        cached: 11,
        cacheWrite: 20,
        cacheWrite1h: 4,
        costUsd: 0.000741
      }
    ]
  })
  await appendFile(owner, reply(13))
  const next = await scan(first.processedFiles)
  expect(read()).toMatchObject({ days: [{ count: 1, input: 36, output: 13, costUsd: 0.000991 }] })
  expect(next.sessions).toMatchObject([
    { totalInputTokens: 5, totalOutputTokens: 13, totalCacheReadTokens: 11 }
  ])
  dashboard(directory, [], { kind: 'clear' }, 'claude')
  await scan(next.processedFiles)
  expect(read()).toMatchObject({ days: [] })
})

// Fork `b` copies owner `a`'s turn; `a` owns it and `b` defers it until `a` disappears.
async function forkedHistory() {
  const owner = join(directory, 'a-owner.jsonl')
  const other = join(directory, 'c-other.jsonl')
  await writeFile(owner, turn('original', 1, 100))
  await writeFile(join(directory, 'b-fork.jsonl'), turn('fork', 1, 100))
  await writeFile(other, turn('other', 2, 50))
  const files = [owner, join(directory, 'b-fork.jsonl'), other]
  vi.mocked(listClaudeTranscriptFiles).mockImplementation(async () => [...files])
  const worktree = { worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }
  const scan = async (displayName: string, stopAtCheckpoint = false) => {
    const rows = [{ ...worktree, displayName }]
    const ref = {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
    }
    const previous = await readClaudeUsageSourceCache(ref)
    try {
      const result = await scanClaudeUsageFiles(
        rows.map((row) => ({ repoId: 'repo', ...row })),
        previous.sources,
        undefined,
        [],
        previous.verifiedSources,
        async (checkpoint) => {
          await writeClaudeUsageSourceCache(ref, checkpoint)
          if (stopAtCheckpoint) {
            throw new WorkerStopped()
          }
        }
      )
      await writeClaudeUsageSourceCache(ref, result.processedFiles)
      return result.dailyAggregates.map((day) => [day.projectLabel, day.inputTokens])
    } catch (error) {
      if (error instanceof WorkerStopped) {
        return null
      }
      throw error
    }
  }
  const deleteOwner = async () => {
    await unlink(owner)
    files.splice(0, 1)
  }
  return { scan, deleteOwner, other }
}

it('never checkpoints away a pending reclaim, so a quit mid-scan loses no usage', async () => {
  const history = await forkedHistory()
  expect(await history.scan('wt')).toEqual([['wt', 150]])
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000))
  await history.deleteOwner()
  await writeFile(history.other, turn('other', 2, 50) + turn('other', 3, 25))
  await history.scan('wt', true)
  expect(await history.scan('wt')).toEqual([['wt', 175]])
})

it('hands shared turns to the fork when their owner is deleted between its stat and its read', async () => {
  const owner = join(directory, 'a-owner.jsonl')
  const fork = join(directory, 'b-fork.jsonl')
  await writeFile(owner, turn('original', 1, 100))
  await writeFile(fork, turn('fork', 1, 100))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, fork])
  const first = await scanClaudeUsageFiles([])
  await writeFile(owner, turn('original', 1, 100) + turn('original', 2, 50))
  const second = await scanClaudeUsageFiles([], first.processedFiles, () =>
    rmSync(owner, { force: true })
  )
  expect(second.processedFiles.map((file) => file.path)).toEqual([fork])
  expect(second.dailyAggregates.map((day) => day.inputTokens)).toEqual([100])
})

it('counts usage with non-string IDs, cwd and model while still merging duplicates by UUID or message ID', async () => {
  const file = join(directory, 'demo.jsonl')
  const row = (id: unknown, input: number, fields: { requestId?: unknown; uuid?: unknown } = {}) =>
    `${JSON.stringify({
      type: 'assistant',
      sessionId: 'demo',
      timestamp: '2026-10-09T12:00:00.000Z',
      cwd: 42,
      message: { id, model: 42, usage: { input_tokens: input } },
      ...fields
    })}\n`
  await writeFile(
    file,
    row(42, 20, { uuid: 'fallback' }) +
      row(null, 10, { uuid: 'fallback' }) +
      row('42', 30, { requestId: 42 }) +
      row('42', 40) +
      row(null, 50, { uuid: 42 }) +
      row(null, 60, { uuid: '42' })
  )
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([file])

  const result = await scanClaudeUsageFiles([], [], undefined, [])
  expect(result.sessions).toMatchObject([{ turnCount: 4, totalInputTokens: 170 }])
})

it('propagates higher output tokens from a deferred duplicate copy to the owning file without double-counting', async () => {
  const owner = join(directory, 'a-owner.jsonl')
  const duplicate = join(directory, 'b-subagent.jsonl')
  await writeFile(owner, turn('lead', 1, 2, 10))
  await writeFile(duplicate, turn('sub', 1, 2, 3080))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, duplicate])
  const rows = [{ worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }]
  const ref = {
    path: join(directory, 'sources.json'),
    schemaVersion: 7,
    worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
  }

  const first = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    [],
    undefined,
    []
  )
  expect(first.sessions).toHaveLength(1)
  expect(first.sessions[0].turnCount).toBe(1)
  expect(first.sessions[0].totalOutputTokens).toBe(3080)
  expect(first.dailyAggregates[0].outputTokens).toBe(3080)

  // Persisted owner projection must pass integrity verification and retain the promoted count on reuse.
  await writeClaudeUsageSourceCache(ref, first.processedFiles)
  const cached = await readClaudeUsageSourceCache(ref)
  expect(cached.sources).toHaveLength(2)
  const second = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    cached.sources,
    undefined,
    [],
    cached.verifiedSources
  )
  expect(second.sessions[0].turnCount).toBe(1)
  expect(second.sessions[0].totalOutputTokens).toBe(3080)
})

it('updates checkpointed (>12KB) owner projections with deferred maxima and keeps integrity valid on reload', async () => {
  const owner = join(directory, 'a-large-owner.jsonl')
  const duplicate = join(directory, 'b-subagent.jsonl')
  const filler = Array.from({ length: 70 }, (_, index) => turn('lead', index + 2, 1, 1)).join('')
  await writeFile(owner, turn('lead', 1, 2, 10) + filler)
  await writeFile(duplicate, turn('sub', 1, 2, 3080))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([owner, duplicate])
  const rows = [{ worktreeId: 'repo::wt', path: join(directory, 'wt'), displayName: 'wt' }]
  const ref = {
    path: join(directory, 'large-sources.json'),
    schemaVersion: 7,
    worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
  }

  const first = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    [],
    undefined,
    []
  )
  const ownerProjection = first.processedFiles.find((file) => file.path === owner)
  expect(ownerProjection?.parseResumeState).not.toBeNull()
  expect(first.sessions[0].totalOutputTokens).toBe(3080 + 70)

  // Persisted checkpointed owner must pass projectionIntegrity check and preserve promoted count on warm reuse.
  await writeClaudeUsageSourceCache(ref, first.processedFiles)
  const cached = await readClaudeUsageSourceCache(ref)
  expect(
    normalizeClaudeUsageSourceFiles(cached.sources, cached.verifiedSources).resumable.size
  ).toBe(1)
  const second = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    cached.sources,
    undefined,
    [],
    cached.verifiedSources
  )
  expect(second.sessions[0].totalOutputTokens).toBe(3080 + 70)
  expect(second.processedFiles.find((file) => file.path === owner)).toBe(
    cached.sources.find((file) => file.path === owner)
  )
})
