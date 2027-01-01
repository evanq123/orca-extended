import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildUsageReadingSeriesKey,
  parseUsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { UsageReadingsStore } from './usage-readings-store'
import { clearWindows, readWindows, recordCodexQuota } from '../../codex-history/quota'
import { opaqueAccount, opaqueClaudeAccount } from '../../codex-history/identity'

const BASE_MS = Date.UTC(2026, 4, 15, 12, 0, 0)
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function makeCodexLimits(overrides: {
  updatedAt: number
  sessionUsed: number
  weeklyUsed: number
  sessionResetsAt?: number | null
  weeklyResetsAt?: number | null
  accountId?: string | null
  status?: ProviderRateLimits['status']
}): ProviderRateLimits {
  return {
    provider: 'codex',
    status: overrides.status ?? 'ok',
    updatedAt: overrides.updatedAt,
    error: null,
    session: {
      usedPercent: overrides.sessionUsed,
      windowMinutes: 300,
      resetsAt: overrides.sessionResetsAt ?? overrides.updatedAt + 3 * HOUR_MS,
      resetDescription: '3h'
    },
    weekly: {
      usedPercent: overrides.weeklyUsed,
      windowMinutes: 10080,
      resetsAt: overrides.weeklyResetsAt ?? overrides.updatedAt + 4 * DAY_MS,
      resetDescription: '4d'
    },
    usageMetadata:
      overrides.accountId !== undefined
        ? {
            readingAccount: {
              accountId: overrides.accountId,
              runtime: 'host',
              wslDistro: null
            }
          }
        : undefined
  }
}

describe('UsageReadingsStore', () => {
  const tempDirs: string[] = []

  function createTempFile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-usage-readings-'))
    tempDirs.push(dir)
    return join(dir, 'orca-usage-readings.json')
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('deletes all series for a removed account without affecting other accounts or providers', async () => {
    const filePath = createTempFile()
    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS, debounceMs: 10 })
    await store.getSnapshot()

    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: BASE_MS, sessionUsed: 15, weeklyUsed: 30, accountId: 'acct-a' })
    )
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: BASE_MS, sessionUsed: 25, weeklyUsed: 50, accountId: 'acct-b' })
    )
    store.recordProviderLimits(
      'local',
      {
        provider: 'claude',
        status: 'ok',
        updatedAt: BASE_MS,
        error: null,
        session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: null
      },
      'acct-a'
    )

    expect(store.deleteAccount('local', 'codex', 'acct-a')).toBe(true)
    expect(store.deleteAccount('local', 'codex', 'acct-a')).toBe(false)

    const snap = await store.getSnapshot('local')
    expect(Object.keys(snap.series).sort()).toEqual([
      'local|claude|acct-a|session',
      'local|codex|acct-b|session',
      'local|codex|acct-b|weekly'
    ])
    store.stop()
  })

  it('recovers cleanly from corrupt JSON and never persists account emails', async () => {
    const filePath = createTempFile()
    writeFileSync(filePath, '{not valid json', 'utf-8')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS, debounceMs: 10 })
    expect((await store.getSnapshot()).series).toEqual({})

    store.recordProviderLimits('local', {
      provider: 'antigravity',
      status: 'ok',
      updatedAt: BASE_MS,
      error: null,
      session: null,
      weekly: null,
      buckets: [
        {
          id: 'gemini-weekly',
          name: 'Gemini',
          usedPercent: 42,
          windowMinutes: 10080,
          resetsAt: BASE_MS + 2 * DAY_MS,
          resetDescription: '2d'
        }
      ],
      usageMetadata: {
        account: { id: 'agy-1', email: 'private@example.test' }
      }
    })

    await store.flush()
    store.stop()
    warnSpy.mockRestore()

    const raw = readFileSync(filePath, 'utf-8')
    expect(raw).not.toContain('private@example.test')
    expect(raw).toContain('local|antigravity|agy-1|gemini-weekly')
  })

  it('never persists Copilot usernames, merges system-default keys, prunes future points, and bounds same-second updates', async () => {
    const filePath = createTempFile()
    const nowSec = Math.floor(BASE_MS / 1000)
    const weeklyKey = buildUsageReadingSeriesKey('local', 'codex', 'default', 'weekly')
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        series: {
          [weeklyKey]: {
            windowMinutes: 10080,
            points: [[nowSec + 3600, 90, null]]
          }
        }
      }),
      'utf-8'
    )

    let nowMs = BASE_MS
    const store = new UsageReadingsStore(filePath, { now: () => nowMs, debounceMs: 5_000 })
    await store.getSnapshot()

    // Copilot username in usageMetadata.account.id must map to default, never the login.
    store.recordProviderLimits('local', {
      provider: 'copilot',
      status: 'ok',
      updatedAt: nowMs,
      error: null,
      session: null,
      weekly: null,
      monthly: { usedPercent: 30, windowMinutes: 43200, resetsAt: null, resetDescription: null },
      usageMetadata: { account: { id: 'octocat-private', email: null } }
    })

    // Future point was pruned on load, so current reading succeeds; active null + inactive system-default share one series.
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 10, weeklyUsed: 25, accountId: null })
    )
    // Same-second overwrite replaces instead of growing unboundedly.
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 12, weeklyUsed: 28, accountId: null })
    )
    // Inactive system-default key merges into the same 'default' series.
    nowMs += 60_000
    store.recordProviderLimits(
      'local',
      makeCodexLimits({ updatedAt: nowMs, sessionUsed: 15, weeklyUsed: 32 }),
      'codex-system-default'
    )

    // Synchronous stop() flushes pending uncommitted writes.
    store.stop()

    const raw = readFileSync(filePath, 'utf-8')
    expect(raw).not.toContain('octocat-private')
    expect(raw).toContain('local|copilot|default|monthly')
    const parsed = parseUsageReadingsSnapshot(JSON.parse(raw))
    expect(parsed?.snapshot.series[weeklyKey]?.points).toEqual([
      [nowSec, 28, expect.any(Number)],
      [nowSec + 60, 32, expect.any(Number)]
    ])
  })

  it('never leaves a removed account on disk when the app quits before the first load', () => {
    const filePath = createTempFile()
    const key = buildUsageReadingSeriesKey('local', 'codex', 'acct-gone', 'weekly')
    const nowSec = Math.floor(BASE_MS / 1000)
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        series: { [key]: { windowMinutes: 10080, points: [[nowSec, 40, null]] } }
      }),
      'utf-8'
    )
    const store = new UsageReadingsStore(filePath, { now: () => BASE_MS })
    store.deleteAccount('local', 'codex', 'acct-gone')
    store.stop()
    expect(readFileSync(filePath, 'utf-8')).not.toContain('acct-gone')
  })

  it('keeps cleared Codex observations from returning through legacy migration or an in-flight read', () => {
    const filePath = createTempFile()
    const dataDir = dirname(filePath)
    const legacy = JSON.stringify({
      version: 1,
      series: {
        'local|codex|default|weekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 37, null]]
        },
        'remote|codex|default|weekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 52, null]]
        },
        'local|claude|default|weekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 68, null]]
        }
      }
    })
    writeFileSync(filePath, legacy)

    let now = BASE_MS
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      expect(readWindows(dataDir)).toMatchObject([
        { account: 'unknown', window: 'weekly', used: 37, samples: 1, incomplete: true }
      ])
      expect(readWindows(dataDir)).toMatchObject([{ samples: 1 }])
      now += HOUR_MS
      clearWindows(dataDir)
      now += HOUR_MS
      const reading = makeCodexLimits({ updatedAt: now, sessionUsed: 23, weeklyUsed: 43 })
      recordCodexQuota(dataDir, null, reading, BASE_MS)
      expect(readWindows(dataDir)).toEqual([])
      expect(readFileSync(filePath, 'utf-8')).toBe(legacy)

      recordCodexQuota(dataDir, null, reading, now)
      expect(readWindows(dataDir)).toMatchObject([
        { window: 'session', used: 23, samples: 1 },
        { window: 'weekly', used: 43, samples: 1 }
      ])
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps unchanged Codex readings with reset jitter and drops the old forecast after a reset', () => {
    const dataDir = dirname(createTempFile())
    const account = opaqueAccount(JSON.stringify(['user-fixture', 'workspace-fixture']))
    const resetAt = BASE_MS + 3 * HOUR_MS
    let now = BASE_MS
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      for (const { used, jitter } of [
        { used: 20, jitter: 0 },
        { used: 20, jitter: 45_000 },
        { used: 40, jitter: -20_000 }
      ]) {
        const reading = makeCodexLimits({
          updatedAt: now,
          sessionUsed: used,
          weeklyUsed: 30,
          sessionResetsAt: resetAt + jitter
        })
        recordCodexQuota(dataDir, account, { ...reading, weekly: null }, now - 1)
        now += 15 * 60_000
      }
      expect(readWindows(dataDir)).toMatchObject([
        {
          account,
          window: 'session',
          resetAt,
          firstAt: BASE_MS,
          used: 40,
          samples: 3,
          incomplete: false,
          pointsPerHour: 40,
          exhaustAt: BASE_MS + 2 * HOUR_MS
        }
      ])

      const reset = makeCodexLimits({
        updatedAt: now,
        sessionUsed: 5,
        weeklyUsed: 30,
        sessionResetsAt: resetAt + 2 * 60_000
      })
      recordCodexQuota(dataDir, account, { ...reset, weekly: null }, now - 1)
      expect(readWindows(dataDir)).toMatchObject([
        {
          window: 'session',
          resetAt: resetAt + 2 * 60_000,
          samples: 1,
          incomplete: false,
          exhaustAt: null
        },
        {
          window: 'session',
          resetAt,
          samples: 3,
          incomplete: true,
          pointsPerHour: null,
          exhaustAt: null
        }
      ])

      now += 60_000
      const missing = makeCodexLimits({ updatedAt: now, sessionUsed: 0, weeklyUsed: 31 })
      recordCodexQuota(dataDir, account, { ...missing, session: null }, now - 1)
      expect(readWindows(dataDir)).toMatchObject([
        { window: 'weekly', incomplete: false },
        { window: 'session', incomplete: true, pointsPerHour: null, exhaustAt: null },
        { window: 'session', incomplete: true, pointsPerHour: null, exhaustAt: null }
      ])
    } finally {
      clock.mockRestore()
    }
  })

  it('keeps Claude quota clear isolated and preserves the Fable window across a partial status line', () => {
    const filePath = createTempFile()
    const dataDir = dirname(filePath)
    const legacy = JSON.stringify({
      version: 1,
      series: {
        'local|codex|default|weekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 22, null]]
        },
        'local|claude|default|fableWeekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 42, null]]
        },
        'remote|claude|default|weekly': {
          windowMinutes: 10080,
          points: [[BASE_MS / 1000, 72, null]]
        }
      }
    })
    writeFileSync(filePath, legacy)
    const account = opaqueClaudeAccount(JSON.stringify(['user-fixture', 'org-fixture']))
    let now = BASE_MS
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      expect(readWindows(dataDir, 'claude')).toMatchObject([
        { account: 'unknown', window: 'fableWeekly', used: 42, incomplete: true }
      ])
      expect(readWindows(dataDir)).toMatchObject([{ window: 'weekly', used: 22 }])

      now += 60_000
      const base = makeCodexLimits({ updatedAt: now, sessionUsed: 11, weeklyUsed: 36 })
      const fable: ProviderRateLimits = {
        ...base,
        provider: 'claude',
        session: null,
        weekly: null,
        fableWeekly: base.weekly
      }
      recordCodexQuota(dataDir, account, fable, now, 'claude')
      now += 15 * 60_000
      const statusLine: ProviderRateLimits = {
        ...base,
        provider: 'claude',
        weekly: null,
        updatedAt: now,
        usageMetadata: { source: 'live-session' }
      }
      recordCodexQuota(dataDir, account, statusLine, now, 'claude')
      expect(readWindows(dataDir, 'claude')).toMatchObject([
        { account, window: 'session', used: 11, incomplete: false },
        { account, window: 'fableWeekly', used: 36, incomplete: false },
        { account: 'unknown', window: 'fableWeekly', used: 42, incomplete: true }
      ])

      const beganBeforeClear = now
      now += 60_000
      clearWindows(dataDir, 'claude')
      now += 60_000
      recordCodexQuota(dataDir, account, { ...fable, updatedAt: now }, beganBeforeClear, 'claude')
      expect(readWindows(dataDir, 'claude')).toEqual([])
      expect(readWindows(dataDir)).toMatchObject([{ window: 'weekly', used: 22 }])
      expect(readFileSync(filePath, 'utf-8')).toBe(legacy)
    } finally {
      clock.mockRestore()
    }
  })
})
