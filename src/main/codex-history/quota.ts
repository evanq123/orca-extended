import { closeSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexWindow, UsageHistoryProvider } from '#shared/agent-usage/analytics/codex-history'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  DEFAULT_USAGE_READINGS_ACCOUNT_KEY,
  LOCAL_USAGE_READINGS_HOST_ID,
  normalizeUsageReadingAccountKey,
  parseUsageReadingsSnapshot,
  parseUsageReadingSeriesKey
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import SyncDatabase from '../sqlite/sync-database'
import { oldestDay, transaction } from './events'

import {
  opaqueAccount,
  opaqueClaudeAccount,
  CLAUDE_QUOTA_HISTORY_FILE,
  CODEX_QUOTA_HISTORY_FILE
} from './identity'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const MAX_LIVE_AGE_MS = 30 * MINUTE_MS
const TREND_LOOKBACK_MS = 2 * HOUR_MS
const MIN_TREND_SPAN_MS = 15 * MINUTE_MS
const MAX_TREND_GAP_MS = 45 * MINUTE_MS
const RESET_JITTER_MS = MINUTE_MS
const MAX_LEGACY_BYTES = 2 * 1024 * 1024
const UNKNOWN = 'unknown'
type Window = 'session' | 'weekly' | 'monthly' | 'fableWeekly'
const WINDOWS: Record<UsageHistoryProvider, readonly Window[]> = {
  codex: ['session', 'weekly', 'monthly'],
  claude: ['session', 'weekly', 'monthly', 'fableWeekly']
}

type Sample = {
  account: string
  window: Window
  minutes: number
  cycle: number
  at: number
  used: number
  live: number
}

type WindowSummary = Pick<
  CodexWindow,
  'account' | 'minutes' | 'firstAt' | 'lastAt' | 'used' | 'samples'
> & {
  window: Window
  minutes: number
  cycle: number
  live: number
  reported: number | null
  rank: number
}

function isWindow(provider: UsageHistoryProvider, window: string): window is Window {
  return WINDOWS[provider].some((name) => name === window)
}

function cutoff(now: number): number {
  return Date.parse(oldestDay(now))
}

function open(dataDir: string, provider: UsageHistoryProvider): SyncDatabase {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const path = join(
    dataDir,
    provider === 'claude' ? CLAUDE_QUOTA_HISTORY_FILE : CODEX_QUOTA_HISTORY_FILE
  )
  closeSync(openSync(path, 'a', 0o600))
  hardenSqliteDatabaseFiles(path)
  const db = new SyncDatabase(path, { timeout: 100 })
  try {
    db.exec(`
      PRAGMA busy_timeout = 100;
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS quota_samples (
        account TEXT NOT NULL,
        window TEXT NOT NULL,
        minutes INTEGER NOT NULL,
        cycle INTEGER NOT NULL,
        at INTEGER NOT NULL,
        used REAL NOT NULL,
        live INTEGER NOT NULL,
        PRIMARY KEY (account, window, cycle, at)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS quota_samples_by_time ON quota_samples (at);
      CREATE TABLE IF NOT EXISTS quota_latest (
        account TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        windows INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS quota_latest_by_time ON quota_latest (at);
      CREATE TABLE IF NOT EXISTS quota_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `)
    hardenSqliteDatabaseFiles(path)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function readMeta(db: SyncDatabase, key: string): number {
  return Number(db.prepare('SELECT value FROM quota_meta WHERE key = ?').get(key)?.value ?? 0)
}

function writeMeta(db: SyncDatabase, key: string, value: number): void {
  db.prepare('INSERT OR REPLACE INTO quota_meta (key, value) VALUES (?, ?)').run(key, value)
}

function prune(db: SyncDatabase, now: number): void {
  const earliest = cutoff(now)
  db.prepare('DELETE FROM quota_samples WHERE at < ?').run(earliest)
  db.prepare('DELETE FROM quota_latest WHERE at < ?').run(earliest)
}

function makeSample(args: Omit<Sample, 'cycle'> & { resetAt: number | null }): Sample {
  const { resetAt, ...sample } = args
  // A missing reset cannot identify a period; keep those observations in separate duration buckets.
  return {
    ...sample,
    cycle:
      resetAt && resetAt > 0 ? resetAt : -1 - Math.floor(sample.at / (sample.minutes * MINUTE_MS))
  }
}

function insertSamples(db: SyncDatabase, samples: readonly Sample[]): void {
  const insert = db.prepare(`
    INSERT INTO quota_samples (account, window, minutes, cycle, at, used, live)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (account, window, cycle, at) DO UPDATE SET
      minutes = excluded.minutes, used = excluded.used, live = excluded.live
    WHERE excluded.live > quota_samples.live
  `)
  const matchReset = db.prepare(`
    SELECT cycle FROM quota_samples
    WHERE account = ? AND window = ? AND cycle > ? AND cycle < ? AND cycle > 0
    GROUP BY cycle ORDER BY abs(cycle - ?), cycle DESC LIMIT 1
  `)
  for (const { account, window, minutes, cycle, at, used, live } of samples) {
    const match =
      cycle > 0
        ? matchReset.get(account, window, cycle - RESET_JITTER_MS, cycle + RESET_JITTER_MS, cycle)
        : undefined
    insert.run(account, window, minutes, match?.cycle ?? cycle, at, used, live)
  }
}

function readLegacy(dataDir: string, now: number, provider: UsageHistoryProvider): Sample[] | null {
  const path = join(dataDir, 'orca-usage-readings.json')
  let legacy: ReturnType<typeof parseUsageReadingsSnapshot>
  try {
    const info = statSync(path, { throwIfNoEntry: false })
    if (!info?.isFile() || info.size > MAX_LEGACY_BYTES) {
      return null
    }
    legacy = parseUsageReadingsSnapshot(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
  if (!legacy) {
    return null
  }
  const earliest = cutoff(now)
  const samples: Sample[] = []
  for (const [key, series] of Object.entries(legacy.snapshot.series)) {
    const parsed = parseUsageReadingSeriesKey(key)
    if (
      !parsed ||
      parsed.hostId !== LOCAL_USAGE_READINGS_HOST_ID ||
      parsed.provider !== provider ||
      !isWindow(provider, parsed.windowKey)
    ) {
      continue
    }
    const opaque = provider === 'claude' ? opaqueClaudeAccount : opaqueAccount
    const account =
      normalizeUsageReadingAccountKey(parsed.accountKey) === DEFAULT_USAGE_READINGS_ACCOUNT_KEY
        ? UNKNOWN
        : opaque(JSON.stringify(['legacy', parsed.accountKey]))
    for (const [seconds, used, resetSeconds] of series.points) {
      const at = seconds * 1000
      if (at >= earliest && at <= now) {
        samples.push(
          makeSample({
            account,
            window: parsed.windowKey,
            minutes: series.windowMinutes,
            at,
            used,
            resetAt: resetSeconds === null ? null : resetSeconds * 1000,
            live: 0
          })
        )
      }
    }
  }
  return samples
}

function importLegacy(
  db: SyncDatabase,
  dataDir: string,
  now: number,
  provider: UsageHistoryProvider
): void {
  if (readMeta(db, 'legacy_imported') > 0) {
    return
  }
  const samples = readLegacy(dataDir, now, provider)
  if (!samples) {
    return
  }
  transaction(db, () => {
    if (readMeta(db, 'legacy_imported') === 0) {
      const cleared = readMeta(db, 'cleared_at')
      insertSamples(
        db,
        samples.filter(({ at }) => at > cleared)
      )
      writeMeta(db, 'legacy_imported', 1)
    }
  })
}

/** Persists successful observations before the usage chart's thinning and change detection. */
export function recordCodexQuota(
  dataDir: string,
  account: string | null,
  reading: ProviderRateLimits,
  startedAt: number,
  provider: UsageHistoryProvider = 'codex'
): void {
  const now = Date.now()
  const at = reading.updatedAt
  if (
    reading.provider !== provider ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.usageMetadata?.apiKeyBilling ||
    !Number.isSafeInteger(at) ||
    at < startedAt ||
    at > now
  ) {
    return
  }
  const opaque = account ?? UNKNOWN
  let windows = 0
  const samples: Sample[] = []
  for (const [index, window] of WINDOWS[provider].entries()) {
    const value = reading[window]
    if (
      !value ||
      !Number.isFinite(value.usedPercent) ||
      !Number.isSafeInteger(value.windowMinutes) ||
      value.windowMinutes <= 0
    ) {
      continue
    }
    windows |= 1 << index
    samples.push(
      makeSample({
        account: opaque,
        window,
        minutes: value.windowMinutes,
        at,
        used: Math.min(100, Math.max(0, value.usedPercent)),
        resetAt:
          value.resetsAt !== null && Number.isSafeInteger(value.resetsAt) ? value.resetsAt : null,
        live: 1
      })
    )
  }
  if (samples.length === 0 && account === null) {
    return
  }
  const partial = provider === 'claude' && reading.usageMetadata?.source === 'live-session'
  const db = open(dataDir, provider)
  try {
    importLegacy(db, dataDir, now, provider)
    transaction(db, () => {
      if (startedAt <= readMeta(db, 'cleared_at')) {
        return
      }
      insertSamples(db, samples)
      db.prepare(`
        INSERT INTO quota_latest (account, at, windows) VALUES (?, ?, ?)
        ON CONFLICT (account) DO UPDATE SET at = excluded.at,
          windows = CASE WHEN ? THEN quota_latest.windows | excluded.windows ELSE excluded.windows END
        WHERE excluded.at >= quota_latest.at
      `).run(opaque, at, windows, partial ? 1 : 0)
      prune(db, now)
    })
  } finally {
    db.close()
  }
}

function periodKey({
  account,
  window,
  cycle
}: Pick<Sample, 'account' | 'window' | 'cycle'>): string {
  return `${account}|${window}|${cycle}`
}

type TrendPoint = Pick<Sample, 'at' | 'used'>

function readTrends(db: SyncDatabase, now: number): Map<string, TrendPoint[]> {
  const trends = new Map<string, TrendPoint[]>()
  const rows = db
    .prepare(`
    SELECT account, window, cycle, at, used FROM quota_samples
    WHERE at BETWEEN ? AND ? AND live = 1 AND cycle > ? AND account <> ?
      AND at >= cycle - minutes * ${MINUTE_MS}
    ORDER BY at
  `)
    .iterate(now - TREND_LOOKBACK_MS, now, now, UNKNOWN)
  for (const row of rows) {
    const key = `${String(row.account)}|${String(row.window)}|${String(row.cycle)}`
    const point = { at: Number(row.at), used: Number(row.used) }
    const points = trends.get(key)
    if (points) {
      points.push(point)
    } else {
      trends.set(key, [point])
    }
  }
  return trends
}

function summarize(
  row: WindowSummary,
  points: TrendPoint[] | undefined,
  now: number,
  provider: UsageHistoryProvider
): CodexWindow {
  const { account, window, minutes, cycle, firstAt, lastAt, used, samples, live, reported, rank } =
    row
  const resetAt = cycle > 0 ? cycle : null
  const coverageEnd = resetAt === null ? now : Math.min(now, resetAt)
  const missing = reported !== null && (reported & (1 << WINDOWS[provider].indexOf(window))) === 0
  const incomplete =
    account === UNKNOWN ||
    !live ||
    resetAt === null ||
    lastAt > resetAt ||
    coverageEnd - lastAt > MAX_LIVE_AGE_MS ||
    (resetAt > now && (missing || rank !== 1))
  let pointsPerHour: number | null = null
  let exhaustAt: number | null = null
  if (!incomplete && resetAt !== null && resetAt > now && points && points.length >= 3) {
    const first = points[0]
    const last = points.at(-1)!
    const span = last.at - first.at
    if (
      span >= MIN_TREND_SPAN_MS &&
      last.at === lastAt &&
      points.every((point, index) => {
        const previous = points[index - 1]
        return (
          !previous || (point.used >= previous.used && point.at - previous.at <= MAX_TREND_GAP_MS)
        )
      })
    ) {
      pointsPerHour = ((last.used - first.used) * HOUR_MS) / span
      if (pointsPerHour > 0 && used < 100) {
        const predicted = Math.ceil(lastAt + ((100 - used) / pointsPerHour) * HOUR_MS)
        if (predicted > now && predicted < resetAt) {
          exhaustAt = predicted
        }
      }
    }
  }
  return {
    account,
    window,
    minutes,
    resetAt,
    firstAt,
    lastAt,
    used,
    samples,
    incomplete,
    pointsPerHour,
    exhaustAt
  }
}

export function readWindows(
  dataDir: string,
  provider: UsageHistoryProvider = 'codex'
): CodexWindow[] {
  const now = Date.now()
  const db = open(dataDir, provider)
  try {
    importLegacy(db, dataDir, now, provider)
    prune(db, now)
    const trends = readTrends(db, now)
    const rows = db
      .prepare(`
      WITH periods AS (
        SELECT account, window, cycle, min(at) AS firstAt, max(at) AS lastAt,
          count(*) AS samples, max(live) AS live
        FROM quota_samples
        WHERE at BETWEEN ? AND ?
        GROUP BY account, window, cycle
      )
      SELECT periods.*, sample.used, sample.minutes, quota_latest.windows AS reported,
        row_number() OVER (
          PARTITION BY periods.account, periods.window
          ORDER BY periods.lastAt DESC, periods.cycle DESC
        ) AS rank
      FROM periods JOIN quota_samples AS sample USING (account, window, cycle)
      LEFT JOIN quota_latest USING (account)
      WHERE sample.at = periods.lastAt
      ORDER BY periods.lastAt DESC, periods.account, periods.window, periods.cycle DESC
    `)
      .all(cutoff(now), now)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection matches WindowSummary, including the nullable outer join.
    return (rows as WindowSummary[]).map((row) =>
      summarize(row, trends.get(periodKey(row)), now, provider)
    )
  } finally {
    db.close()
  }
}

export function clearWindows(dataDir: string, provider: UsageHistoryProvider = 'codex'): void {
  const db = open(dataDir, provider)
  try {
    transaction(db, () => {
      db.exec('DELETE FROM quota_samples; DELETE FROM quota_latest;')
      writeMeta(db, 'cleared_at', Math.max(Date.now(), readMeta(db, 'cleared_at')))
      writeMeta(db, 'legacy_imported', 1)
    })
    db.pragma('incremental_vacuum')
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
}
