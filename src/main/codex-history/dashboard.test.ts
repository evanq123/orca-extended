import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexEvent, HistoryState } from '#shared/agent-usage/analytics/codex-history'
import { dashboard } from './dashboard'
import { opaqueAccount } from './identity'
import { backfillAcpHistory } from './acp-backfill'
import { recordEvents, withHistory } from './events'
import { summaryPage } from './summary'

const now = Date.parse('2026-11-19T15:12:34.567Z')
const id = 'remote'
const peer = { id, name: 'Remote', createdAt: 1, pairingRevision: 2 }
const original: CodexEvent = {
  at: now,
  key: 'private-turn',
  project: 'private-folder/project',
  session: 'private-session',
  root: 'private-parent',
  account: opaqueAccount('private-account'),
  model: 'gpt-6-sol',
  effort: 'high',
  tier: 'fast',
  agent: 'subagent',
  input: 100,
  cached: 50,
  output: 20,
  reasoning: 10,
  costUsd: 0.00062
}
const extra = { ...original, key: 'another-turn', input: 70, costUsd: null }
let local: string
let remote: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now })
  local = mkdtempSync(join(tmpdir(), 'orca-history-'))
  remote = mkdtempSync(join(tmpdir(), 'orca-history-peer-'))
  dashboard(local, [peer], { kind: 'enable', id, enabled: true })
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(local, { recursive: true, force: true })
  rmSync(remote, { recursive: true, force: true })
})

function read(scope = 'all', host = peer): HistoryState {
  const state = dashboard(local, [host], { kind: 'read', scope })
  if (!state) {
    throw new Error('Missing dashboard')
  }
  return state
}

function response() {
  const [target] = read().targets
  return { kind: 'receive' as const, target, pages: [summaryPage(remote, target.cursor)] }
}

it('keeps thread details local and counts copied events only once across incremental syncs', () => {
  recordEvents(local, [original])
  recordEvents(remote, [original])
  const first = response()
  const wire = JSON.stringify(first.pages)
  expect(wire).not.toContain('private-')
  expect(wire).not.toContain(String(now))
  dashboard(local, [peer], first)
  expect(read().days).toMatchObject([{ host: 'local', input: 100, session: 'private-session' }])

  recordEvents(remote, [original, extra])
  const next = response()
  expect(next.pages[0].groups).toMatchObject([{ input: 70, costUsd: null }])
  dashboard(local, [peer], next)
  expect(() => dashboard(local, [peer], next)).toThrow('Stale Codex usage request')
  expect(read()).toMatchObject({
    partial: false,
    days: [
      { host: 'local', input: 100, count: 1 },
      { host: id, input: 70, count: 1, session: null, project: null, root: null }
    ]
  })
})

it('flags partially overlapping summaries without losing the remote-only view', () => {
  recordEvents(local, [original])
  recordEvents(remote, [original, extra])
  dashboard(local, [peer], response())
  expect(read()).toMatchObject({ partial: true, days: [{ host: 'local', input: 100 }] })
  expect(read(id).days).toMatchObject([
    { input: 170, output: 40, reasoning: 20, cached: 100, costUsd: null, count: 2 }
  ])
})

it('replaces the cached generation after clear and ignores old rollouts replayed during backfill', () => {
  recordEvents(remote, [original])
  dashboard(local, [peer], response())
  expect(read().days).toMatchObject([{ input: 100 }])
  dashboard(remote, [], { kind: 'clear' })
  vi.setSystemTime(now + 1000)
  recordEvents(remote, [original, { ...extra, at: now + 1000 }])
  dashboard(local, [peer], response())
  expect(read().days).toMatchObject([{ input: 70, count: 1 }])
})

it('purges cached data on opt-out and refuses delayed payloads after re-enabling or replacing a pairing', () => {
  recordEvents(remote, [original])
  const first = response()
  dashboard(local, [peer], first)
  dashboard(local, [peer], {
    kind: 'link',
    id,
    account: opaqueAccount('private-account'),
    localAccount: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  })
  expect(read().days).toMatchObject([{ account: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }])
  dashboard(local, [peer], { kind: 'enable', id, enabled: false })
  const disabled = read()
  expect(disabled).toMatchObject({ days: [], targets: [] })
  expect(disabled.links).toEqual({})
  dashboard(local, [peer], { kind: 'enable', id, enabled: true })
  expect(() => dashboard(local, [peer], first)).toThrow('Stale Codex usage request')

  dashboard(local, [peer], response())
  recordEvents(remote, [extra])
  const delayed = response()
  const replacement = { ...peer, pairingRevision: 3 }
  expect(() => dashboard(local, [replacement], delayed)).toThrow('Stale Codex usage request')
  expect(read('all', replacement)).toMatchObject({ days: [], targets: [] })
})

it('expires cached and detailed usage even when the peer stays offline', () => {
  recordEvents(local, [original])
  recordEvents(remote, [extra])
  dashboard(local, [peer], response())
  expect(read().days).toHaveLength(2)
  vi.setSystemTime(Date.parse('2027-11-20T00:00:00Z'))
  expect(read()).toMatchObject({
    days: [],
    hosts: [{ accounts: [] }, { accounts: [], status: 'cached' }]
  })
  expect(summaryPage(local, null).groups).toEqual([])
})

it('keeps desktop mutations and unredacted history inaccessible to paired usage calls', async () => {
  const { createUsageService } = await import('../backend/usage-service')
  const usage = createUsageService({
    signal: new AbortController().signal,
    userDataPath: local,
    readCatalog: async () => ({ repoIds: [], worktreesByRepo: [] }),
    claudeProfileDirs: async () => [],
    openCodeAccountDataDirs: async () => [],
    telemetry: { isEnabled: async () => false, capture: async () => false }
  })
  try {
    recordEvents(local, [original])
    const requests = [{ kind: 'clear' }, { kind: 'read', scope: 'local' }]
    for (const provider of ['antigravity', 'grok']) {
      await expect(
        usage.invoke(
          `${provider}Usage:dashboard`,
          { pairs: [], request: { kind: 'tracking', enabled: true } },
          false
        )
      ).rejects.toThrow('not supported')
    }
    for (const request of requests) {
      await expect(
        usage.invoke('codexUsage:dashboard', { pairs: [peer], request }, false)
      ).rejects.toThrow('not supported')
    }
    await expect(usage.invoke('codexUsage:historyV1', null, false)).resolves.toEqual({
      version: 1,
      disabled: true
    })
    expect(read().days).toMatchObject([{ input: 100, session: 'private-session' }])
  } finally {
    await usage.stop()
  }
})

it('keeps the freshest quota percentage across peers even when their reset times drift', async () => {
  const { recordCodexQuota } = await import('./quota')
  const capture = (dir: string, at: number, usedPercent: number) => {
    vi.setSystemTime(at)
    recordCodexQuota(
      dir,
      original.account,
      {
        provider: 'codex',
        updatedAt: at,
        status: 'ok',
        error: null,
        session: {
          usedPercent,
          resetsAt: at + 7200000,
          windowMinutes: 300,
          resetDescription: null
        },
        weekly: null
      },
      at - 1
    )
  }
  capture(local, now, 24)
  capture(remote, now + 45_000, 30)
  dashboard(local, [peer], response())
  expect(read().windows).toMatchObject([{ host: id, used: 30 }])
  expect(read('local').windows).toMatchObject([{ host: 'local', used: 24 }])
})

it('rejects cross-provider syncs and replaces a corrected Claude page without clearing Codex', () => {
  const claude = (request: unknown) => dashboard(local, [peer], request, 'claude')
  const snapshot = () => claude({ kind: 'read', scope: 'all' })
  const turn = {
    ...original,
    model: 'claude-sonnet-4-6',
    reasoning: 0,
    cacheWrite: 15,
    cacheWrite1h: 5
  }
  recordEvents(remote, [turn], 'claude')
  recordEvents(local, [original])
  expect(snapshot()?.targets).toEqual([])
  claude({ kind: 'enable', id, enabled: true })
  const target = snapshot()?.targets[0]
  const first = summaryPage(remote, null, 'claude')
  expect(JSON.stringify(first)).not.toContain('private-')
  expect(() => claude({ kind: 'receive', target, pages: [summaryPage(remote, null)] })).toThrow(
    'Invalid usage history source'
  )
  expect(() =>
    dashboard(local, [peer], { kind: 'receive', target: read().targets[0], pages: [first] })
  ).toThrow('Invalid usage history source')
  claude({ kind: 'receive', target, pages: [first] })
  expect(snapshot()?.days).toMatchObject([
    { input: 100, cacheWrite: 15, cacheWrite1h: 5, output: 20 }
  ])
  const linked = opaqueAccount('local')
  claude({ kind: 'link', id, account: turn.account, localAccount: linked })
  recordEvents(
    remote,
    [{ ...turn, input: 110, cached: 40, cacheWrite: 20, cacheWrite1h: 8, output: 45 }],
    'claude',
    { correctionsOnly: true }
  )
  const next = summaryPage(remote, first.cursor, 'claude')
  expect(next.cursor.generation).not.toBe(first.cursor.generation)
  claude({ kind: 'receive', target: snapshot()?.targets[0], pages: [next] })
  expect(snapshot()?.days).toMatchObject([
    {
      host: id,
      account: linked,
      count: 1,
      input: 120,
      cached: 50,
      cacheWrite: 20,
      cacheWrite1h: 8,
      output: 45
    }
  ])
  claude({ kind: 'clear' })
  expect(snapshot()).toMatchObject({ days: [], targets: [] })
  expect(read().days).toMatchObject([{ input: 100, output: 20, model: 'gpt-6-sol' }])
  expect(read().targets[0].id).toBe(id)
})

it('isolates ACP tracking consent, deduplicates reattached prompts and rejects mislabeled summaries', () => {
  const readLocal = () => dashboard(local, [peer], { kind: 'read', scope: 'all' }, 'antigravity')
  const setTracking = (enabled: boolean) =>
    dashboard(remote, [], { kind: 'tracking', enabled }, 'antigravity')
  const event = {
    ...original,
    model: 'gemini-pro',
    cacheWrite: 20,
    costUsd: null,
    tier: null,
    effort: null
  }
  recordEvents(remote, [event], 'antigravity')
  expect(readLocal()?.trackingEnabled).toBe(false)
  vi.setSystemTime(now + 10)
  setTracking(true)
  const turn = { ...event, at: now + 11, key: 'private-result' }
  vi.setSystemTime(now + 12)
  recordEvents(remote, [event, turn, turn], 'antigravity')
  recordEvents(remote, [turn], 'grok')
  expect(dashboard(remote, [], { kind: 'read', scope: 'local' }, 'grok')).toMatchObject({
    trackingEnabled: false,
    days: []
  })
  dashboard(local, [peer], { kind: 'enable', id, enabled: true }, 'antigravity')
  const target = readLocal()?.targets[0]
  const page = summaryPage(remote, null, 'antigravity')
  expect(JSON.stringify(page)).not.toContain('private-')
  const receivePage = (p: unknown) =>
    dashboard(local, [peer], { kind: 'receive', target, pages: [p] }, 'antigravity')
  expect(() => receivePage({ ...page, provider: 'grok' })).toThrow('Invalid usage history source')
  receivePage(page)
  expect(readLocal()?.days).toMatchObject([
    { input: 100, output: 20, cached: 50, cacheWrite: 20, reasoning: 10, count: 1, session: null }
  ])
  setTracking(false)
  vi.setSystemTime(now + 13)
  recordEvents(remote, [{ ...turn, at: now + 13, key: 'after-disable' }], 'antigravity')
  expect(dashboard(remote, [], { kind: 'read', scope: 'local' }, 'antigravity')).toMatchObject({
    trackingEnabled: false,
    days: [{ count: 1 }]
  })
  setTracking(true)
  recordEvents(
    remote,
    [
      {
        ...turn,
        key: 'unknown-details',
        at: now + 13,
        model: null,
        cacheWrite: null,
        cached: 0,
        reasoning: null
      }
    ],
    'antigravity'
  )
  const next = summaryPage(remote, page.cursor, 'antigravity')
  expect(next.groups).toMatchObject([{ cached: 0, cacheWrite: null, reasoning: null }])
  dashboard(local, [peer], { kind: 'clear' }, 'antigravity')
  expect(readLocal()).toMatchObject({ days: [], targets: [], trackingEnabled: false })
})

it('keeps provider quota aliases private and rejects mismatched windows on the sync wire', async () => {
  const { recordCodexQuota } = await import('./quota')
  const start = now - 1000
  const base = {
    updatedAt: now,
    weekly: null,
    session: null,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli' }
  } as const
  const window = {
    usedPercent: 8,
    windowMinutes: 300,
    resetsAt: now + 60000,
    resetDescription: null
  }
  const record = () =>
    recordCodexQuota(
      remote,
      original.account,
      {
        ...base,
        provider: 'antigravity',
        buckets: ['private-bucket', 'gemini-5h'].map((id) => ({
          ...window,
          id,
          name: 'private-label'
        }))
      },
      start,
      'antigravity'
    )
  record()
  record()
  recordCodexQuota(
    remote,
    original.account,
    { ...base, provider: 'grok', weekly: { ...window, windowMinutes: 0 } },
    start,
    'grok'
  )
  const agy = summaryPage(remote, null, 'antigravity')
  expect(JSON.stringify(agy)).not.toContain('private-')
  expect(agy.windows).toHaveLength(2)
  expect(agy.windows.map((w) => w.window)).toContain('gemini-5h')
  expect(agy.windows.every((w) => w.samples === 1 && w.used === 8)).toBe(true)
  const grok = summaryPage(remote, null, 'grok')
  expect(grok.windows).toMatchObject([
    { window: 'unknown', minutes: null, pointsPerHour: null, incomplete: true }
  ])
  dashboard(local, [peer], { kind: 'enable', id, enabled: true }, 'grok')
  const target = dashboard(local, [peer], { kind: 'read', scope: 'all' }, 'grok')?.targets[0]
  expect(() =>
    dashboard(
      local,
      [peer],
      { kind: 'receive', target, pages: [{ ...grok, windows: agy.windows }] },
      'grok'
    )
  ).toThrow('Invalid usage history source')
  dashboard(remote, [], { kind: 'clear' }, 'antigravity')
  record()
  expect(summaryPage(remote, null, 'antigravity').windows).toEqual([])
  expect(summaryPage(remote, null, 'grok').windows).toHaveLength(1)
})

it('keeps the Grok import before first consent, including across pauses and old databases', async () => {
  const root = join(remote, 'sessions', 'private-id')
  mkdirSync(root, { recursive: true })
  const turn = (turnId: string, at: number) => ({
    turnId,
    endedAt: new Date(at).toISOString(),
    primaryModelId: 'grok',
    inputTokens: 23,
    outputTokens: 5,
    totalTokens: 28,
    cachedReadTokens: 8,
    cacheCreationTokens: 2,
    reasoningTokens: 4
  })
  writeFileSync(
    join(root, 'usage.json'),
    JSON.stringify({
      sessionId: 'private-id',
      session: { inputTokens: 200 },
      turns: [
        turn('agent:1', now - 5),
        turn('agent:1', now - 5),
        turn('old', now - 400 * 86400000),
        turn('boundary', now),
        turn('during-pause', now + 2),
        { ...turn('partial', now - 10), usageIsIncomplete: true },
        { ...turn('inconsistent', now - 8), totalTokens: 100 }
      ]
    })
  )
  let seen = 0
  const scan = () =>
    backfillAcpHistory(
      remote,
      'grok',
      (n) => {
        seen += n
      },
      false,
      [[remote, ['sessions']]]
    )
  const toggle = (enabled: boolean) => dashboard(remote, [], { kind: 'tracking', enabled }, 'grok')
  await scan()
  expect(seen).toBe(0)
  toggle(true)
  recordEvents(
    remote,
    [{ ...original, account: null, tier: null, effort: null, costUsd: null }],
    'grok'
  )
  // Upgrade a database created by a build that only recorded live prompts.
  withHistory(
    remote,
    (db) => db.exec('DROP TABLE acp_backfill; ALTER TABLE events DROP COLUMN saved'),
    'grok'
  )
  const previous = summaryPage(remote, null, 'grok')
  vi.setSystemTime(now + 1)
  toggle(false)
  await scan()
  expect(seen).toBe(0)
  vi.setSystemTime(now + 3)
  toggle(true)
  await scan()
  await scan()
  expect(seen).toBe(1)
  const history = dashboard(remote, [], { kind: 'read', scope: 'local' }, 'grok')
  expect(history?.backfillIncomplete).toBe(true)
  expect(history?.days).toHaveLength(2)
  expect(history?.days.find((row) => row.saved)).toMatchObject({
    count: 1,
    model: 'grok',
    input: 23,
    output: 5,
    cached: 8,
    cacheWrite: 2,
    reasoning: 4
  })
  expect(summaryPage(remote, null, 'grok')).toEqual(previous)
  const updated = summaryPage(remote, previous.cursor, 'grok', true)
  expect(updated.cursor.generation).not.toEqual(previous.cursor.generation)
  expect(updated.groups).toHaveLength(2)
  expect(JSON.stringify(updated)).not.toContain('private-')
})

it('counts completed Antigravity steps once across mirrors and keeps cache reads separate on peers', async () => {
  const step = {
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    step_index: 12,
    created_at: new Date(now - 2).toISOString(),
    model: 'example',
    input_tokens: 3,
    output_tokens: 2,
    cache_read_tokens: 100,
    text: 'private-message'
  }
  const logs = join(remote, 'brain', 'private-chat', '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(logs, 'transcript.jsonl'),
    [
      step,
      { ...step, status: 'CANCELED', step_index: 13 },
      { ...step, type: 'USER_INPUT', step_index: 14 },
      { ...step, step_index: 15, created_at: new Date(now).toISOString() }
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')
  )
  const chunks = join(
    remote,
    'copy',
    'private-chat',
    '.system_generated',
    'logs',
    'chunks',
    'transcript'
  )
  mkdirSync(chunks, { recursive: true })
  writeFileSync(join(chunks, '0.jsonl'), JSON.stringify(step))
  dashboard(remote, [], { kind: 'tracking', enabled: true }, 'antigravity')
  await backfillAcpHistory(remote, 'antigravity', () => {}, false, [
    [remote, ['brain']],
    [remote, ['copy']]
  ])
  expect(summaryPage(remote, null, 'antigravity').groups).toEqual([])
  const page = summaryPage(remote, null, 'antigravity', true)
  expect(JSON.stringify(page)).not.toContain('private-')
  dashboard(local, [peer], { kind: 'enable', id, enabled: true }, 'antigravity')
  const snapshot = () => dashboard(local, [peer], { kind: 'read', scope: 'all' }, 'antigravity')
  const target = snapshot()?.targets[0]
  const receive = (p: unknown) =>
    dashboard(local, [peer], { kind: 'receive', target, pages: [p] }, 'antigravity')
  expect(() =>
    receive({ ...page, groups: page.groups.map((row) => ({ ...row, saved: 0 })) })
  ).toThrow()
  receive(page)
  expect(snapshot()?.days).toMatchObject([
    { count: 1, saved: 1, input: 3, output: 2, cached: 100, reasoning: null, session: null }
  ])
})

it.each(['tracking', 'clear'] as const)(
  'discards a pending import after %s changes',
  async (kind) => {
    const root = join(remote, 'sessions', 'session')
    mkdirSync(root, { recursive: true })
    writeFileSync(
      join(root, 'usage.json'),
      JSON.stringify({
        sessionId: 'session',
        turns: [
          { turnId: '1', endedAt: new Date(now - 1).toISOString(), inputTokens: 5, outputTokens: 2 }
        ]
      })
    )
    const enable = () => dashboard(remote, [], { kind: 'tracking', enabled: true }, 'grok')
    const scan = (progress: () => void) =>
      backfillAcpHistory(remote, 'grok', progress, false, [[remote, ['sessions']]])
    enable()
    await scan(() => {
      dashboard(remote, [], kind === 'clear' ? { kind } : { kind, enabled: false }, 'grok')
    })
    expect(summaryPage(remote, null, 'grok', true).groups).toEqual([])
    vi.setSystemTime(now + 5)
    enable()
    await scan(() => {})
    expect(summaryPage(remote, null, 'grok', true).groups).toHaveLength(kind === 'clear' ? 0 : 1)
  }
)

it('ignores a linked usage file and conflicting copies of the same turn on a standalone server', async () => {
  for (const source of ['linked', 'a', 'b']) {
    const dir = join(remote, source, 'chat')
    mkdirSync(dir, { recursive: true })
    const usage = JSON.stringify({
      sessionId: 'chat',
      turns: [
        {
          turnId: source === 'linked' ? 'unrelated' : 'shared',
          endedAt: new Date(now - 5).toISOString(),
          inputTokens: source === 'a' ? 5 : 15,
          outputTokens: 2
        }
      ]
    })
    const path = join(dir, 'usage.json')
    writeFileSync(path, usage)
    if (source === 'linked') {
      linkSync(path, join(remote, 'other.json'))
    }
  }
  await backfillAcpHistory(remote, 'grok', () => {}, true, [
    [remote, ['linked']],
    [remote, ['a']],
    [remote, ['b']]
  ])
  expect(summaryPage(remote, null, 'grok', true).groups).toEqual([])
  expect(dashboard(remote, [], { kind: 'read', scope: 'local' }, 'grok')?.backfillIncomplete).toBe(
    true
  )
})

it('repairs a completed Antigravity import once across isolated chat folders with the original cutoff', async () => {
  const provider = 'antigravity'
  vi.stubEnv('GEMINI_HOME', join(remote, 'gemini'))
  vi.stubEnv('USERPROFILE', remote)
  try {
    const write = (store: string, index: number, at = now - 10) => {
      const logs = join(store, 'brain', 'private-id', '.system_generated', 'logs')
      mkdirSync(logs, { recursive: true })
      writeFileSync(
        join(logs, 'transcript.jsonl'),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          step_index: index,
          created_at: new Date(at).toISOString(),
          input_tokens: index,
          output_tokens: 1
        })
      )
    }
    const slot = (name: string) => join(remote, 'agy-sessions', name.repeat(32))
    const readPage = () => summaryPage(remote, null, provider, true)
    const scan = () => backfillAcpHistory(remote, provider, () => {})
    dashboard(remote, [], { kind: 'tracking', enabled: true }, provider)
    write(join(remote, 'gemini', 'antigravity-cli'), 1)
    await scan()
    const originalPage = readPage()
    expect(originalPage.groups).toMatchObject([{ input: 1, output: 1 }])
    // Recreate the previous release branch's completed import without a coverage marker.
    withHistory(
      remote,
      (db) => {
        if (
          db.prepare("SELECT 1 FROM pragma_table_info('acp_backfill') WHERE name='coverage'").get()
        ) {
          db.exec('ALTER TABLE acp_backfill DROP COLUMN coverage')
        }
      },
      provider
    )
    vi.setSystemTime(now + 100)
    write(slot('a'), 2)
    write(slot('b'), 2)
    write(slot('c'), 3, now + 1)
    write(slot('z'), 4)
    write(join(remote, 'antigravity-api-v2', 'antigravity-acp'), 5)
    write(join(remote, 'antigravity-agy-chat', 'antigravity-acp'), 6)
    await Promise.all([scan(), scan()])
    const repaired = summaryPage(remote, originalPage.cursor, provider, true)
    expect(repaired.groups).toMatchObject([{ input: 14, output: 4, saved: 1 }])
    expect(repaired.cursor.generation).not.toBe(originalPage.cursor.generation)
    expect(repaired.source).toBe(originalPage.source)
    write(slot('d'), 7)
    await scan()
    expect(readPage()).toEqual(repaired)
    dashboard(remote, [], { kind: 'clear' }, provider)
    await scan()
    expect(readPage().groups).toEqual([])
  } finally {
    vi.unstubAllEnvs()
  }
})
