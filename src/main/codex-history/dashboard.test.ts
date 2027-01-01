import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexEvent, HistoryState } from '#shared/agent-usage/analytics/codex-history'
import { dashboard } from './dashboard'
import { opaqueAccount } from './identity'
import { recordEvents } from './events'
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
