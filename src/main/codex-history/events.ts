import { createHash, randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { correctionWriter } from './claude-corrections'
import type { CodexEvent, UsageHistoryProvider } from '#shared/agent-usage/analytics/codex-history'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import SyncDatabase from '../sqlite/sync-database'

// Retain whole UTC days so the same cutoff applies to detailed and remote daily data.
export function oldestDay(now = Date.now()): string {
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1)
  return cutoff.toISOString().slice(0, 10)
}

export function historyPath(dir: string, provider: UsageHistoryProvider) {
  return join(dir, provider === 'claude' ? 'claude-history-v1.sqlite' : 'codex-history-v1.sqlite')
}
export function withHistory<T>(
  dir: string,
  operation: (db: SyncDatabase) => T,
  provider: UsageHistoryProvider = 'codex'
): T {
  const path = historyPath(dir, provider)
  const claude = provider === 'claude'
  closeSync(openSync(path, 'a', 0o600))
  hardenSqliteDatabaseFiles(path)
  const db = new SyncDatabase(path, { timeout: 2000 })
  try {
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL, cleared INTEGER NOT NULL ${claude ? ', revision TEXT' : ''}
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT UNIQUE NOT NULL,
        at INTEGER NOT NULL, day TEXT NOT NULL, model TEXT, effort TEXT, tier TEXT, agent TEXT,
        account TEXT, project TEXT, session TEXT, root TEXT,
        input INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL,
        reasoning INTEGER NOT NULL, costUsd REAL
        ${claude ? ', cacheWrite INTEGER NOT NULL, cacheWrite1h INTEGER NOT NULL' : ''}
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

function validEvent(e: CodexEvent, min: number, max: number): boolean {
  const writes = e.cacheWrite ?? 0
  const long = e.cacheWrite1h ?? 0
  return (
    Boolean(e.key) &&
    Number.isFinite(e.at) &&
    e.at >= min &&
    e.at <= max &&
    [e.input, e.cached, e.output, e.reasoning, writes, long].every(
      (n) => Number.isSafeInteger(n) && n >= 0
    ) &&
    long <= writes &&
    writes + e.cached <= e.input
  )
}

export function recordEvents(
  dir: string,
  events: CodexEvent[],
  provider: UsageHistoryProvider = 'codex',
  correctionsOnly = false,
  estimate?: (event: CodexEvent) => number | null
): void {
  if (!events.length) {
    return
  }
  withHistory(
    dir,
    (db) =>
      transaction(db, () => {
        const min = Math.max(
          Date.parse(oldestDay()),
          Number(db.prepare('SELECT cleared FROM history').get()?.cleared) + 1
        )
        const max = Date.now() + 300_000
        const correct = provider === 'claude' ? correctionWriter(db, estimate) : null
        const insert = db.prepare(`INSERT OR IGNORE INTO events
      (fingerprint,at,day,model,effort,tier,agent,account,project,session,root,input,cached,output,reasoning,costUsd${correct ? ',cacheWrite,cacheWrite1h' : ''})
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${correct ? ',?,?' : ''})`)
        for (const e of events) {
          if (!validEvent(e, min, max)) {
            continue
          }
          const hash = createHash('sha256')
          if (correct) {
            hash.update('claude-history-v1:')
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
            e.account,
            e.project,
            e.session,
            e.root,
            e.input,
            e.cached,
            e.output,
            e.reasoning,
            e.costUsd,
            ...(correct ? [e.cacheWrite ?? 0, e.cacheWrite1h ?? 0] : [])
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
