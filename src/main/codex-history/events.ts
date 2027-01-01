import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { correctionWriter } from './claude-corrections'
import {
  isAcpHistory,
  type AcpHistoryProvider,
  type CodexEvent,
  type UsageHistoryProvider
} from '#shared/agent-usage/analytics/codex-history'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import SyncDatabase from '../sqlite/sync-database'

// Retain whole UTC days so the same cutoff applies to detailed and remote daily data.
export function oldestDay(now = Date.now()): string {
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1)
  return cutoff.toISOString().slice(0, 10)
}

export function historyPath(dir: string, provider: UsageHistoryProvider) {
  return join(dir, `${provider}-history-v1.sqlite`)
}
export function withHistory<T>(
  dir: string,
  operation: (db: SyncDatabase) => T,
  provider: UsageHistoryProvider = 'codex'
): T {
  const path = historyPath(dir, provider)
  const acp = isAcpHistory(provider)
  const extended = provider !== 'codex'
  const counter = acp ? 'INTEGER' : 'INTEGER NOT NULL'
  closeSync(openSync(path, 'a', 0o600))
  hardenSqliteDatabaseFiles(path)
  const db = new SyncDatabase(path, { timeout: 2000 })
  try {
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL, cleared INTEGER NOT NULL ${provider === 'claude' ? ', revision TEXT' : ''}${acp ? ', trackingSince INTEGER' : ''}
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT UNIQUE NOT NULL,
        at INTEGER NOT NULL, day TEXT NOT NULL, model TEXT, effort TEXT, tier TEXT, agent TEXT,
        account TEXT, project TEXT, session TEXT, root TEXT,
        input INTEGER NOT NULL, cached ${counter}, output INTEGER NOT NULL,
        reasoning ${counter}, costUsd REAL
        ${extended ? `, cacheWrite ${counter}, cacheWrite1h INTEGER NOT NULL` : ''}
      );
      CREATE INDEX IF NOT EXISTS events_day ON events(day);
    `)
    db.prepare('INSERT OR IGNORE INTO history(id,generation,cleared) VALUES (1,?,0)').run(
      randomUUID()
    )
    db.prepare('DELETE FROM events WHERE day < ?').run(oldestDay())
    return operation(db)
  } finally {
    db.close()
  }
}

export function trackingSince(db: SyncDatabase): number | null {
  const value = db.prepare('SELECT trackingSince FROM history').get()?.trackingSince
  return typeof value === 'number' ? value : null
}

// A remote summary request cannot opt a host in or create a database.
export function acpTrackingEnabled(
  dir: string,
  provider: AcpHistoryProvider,
  at = Date.now()
): boolean {
  if (!existsSync(historyPath(dir, provider))) {
    return false
  }
  return withHistory(
    dir,
    (db) => {
      const since = trackingSince(db)
      return since !== null && at >= since
    },
    provider
  )
}

export function transaction<T>(db: SyncDatabase, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function label(value: string | null): string | null {
  return value && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) ? value : null
}

function validEvent(e: CodexEvent, min: number, max: number, acp: boolean): boolean {
  const writes = e.cacheWrite ?? 0
  const long = e.cacheWrite1h ?? 0
  return (
    Boolean(e.key) &&
    Number.isFinite(e.at) &&
    e.at >= min &&
    e.at <= max &&
    (acp || (e.cached !== null && e.reasoning !== null)) &&
    [e.input, e.cached ?? 0, e.output, e.reasoning ?? 0, writes, long].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    long <= writes &&
    writes + (e.cached ?? 0) <= e.input
  )
}

export function recordEvents(
  dir: string,
  events: CodexEvent[],
  provider: UsageHistoryProvider = 'codex',
  options: {
    correctionsOnly?: boolean
    estimate?: (event: CodexEvent) => number | null
    serverTracking?: boolean
  } = {}
): void {
  const { correctionsOnly, estimate, serverTracking } = options
  const acp = isAcpHistory(provider)
  const extended = provider !== 'codex'
  if (!events.length || (acp && !serverTracking && !existsSync(historyPath(dir, provider)))) {
    return
  }
  withHistory(
    dir,
    (db) =>
      transaction(db, () => {
        const since = acp && !serverTracking ? trackingSince(db) : 0
        if (since === null) {
          return
        }
        const min = Math.max(
          since,
          Date.parse(oldestDay()),
          Number(db.prepare('SELECT cleared FROM history').get()?.cleared) + 1
        )
        const max = Date.now() + 300_000
        const correct = provider === 'claude' ? correctionWriter(db, estimate) : null
        const insert = db.prepare(`INSERT OR IGNORE INTO events
      (fingerprint,at,day,model,effort,tier,agent,account,project,session,root,input,cached,output,reasoning,costUsd${extended ? ',cacheWrite,cacheWrite1h' : ''})
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${extended ? ',?,?' : ''})`)
        for (const e of events) {
          if (!validEvent(e, min, max, acp)) {
            continue
          }
          const hash = createHash('sha256')
          if (extended) {
            hash.update(`${provider}-history-v1:`)
          }
          const fingerprint = hash.update(e.key).digest('hex').slice(0, 32)
          if (correctionsOnly) {
            correct?.(fingerprint, e)
            continue
          }
          const result = insert.run(
            fingerprint,
            e.at,
            new Date(e.at).toISOString().slice(0, 10),
            label(e.model),
            label(e.effort),
            e.tier,
            e.agent,
            !acp || (e.account && /^[a-f0-9]{32}$/.test(e.account)) ? e.account : null,
            e.project,
            e.session,
            e.root,
            e.input,
            e.cached,
            e.output,
            e.reasoning,
            e.costUsd,
            ...(extended ? [e.cacheWrite ?? (acp ? null : 0), e.cacheWrite1h ?? 0] : [])
          )
          if (correct && !result.changes) {
            correct(fingerprint, e)
          }
        }
      }),
    provider
  )
}

export function historyGeneration(dir: string, provider: UsageHistoryProvider = 'codex'): string {
  return withHistory(
    dir,
    (db) => String(db.prepare('SELECT generation FROM history').get()?.generation),
    provider
  )
}
