import { createHash, randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import SyncDatabase from '../sqlite/sync-database'

export function opaqueAccount(raw: string): string {
  return createHash('sha256').update('codex-account-v1:').update(raw).digest('hex').slice(0, 32)
}

// Retain whole UTC days so the same cutoff applies to detailed and remote daily data.
export function oldestDay(now = Date.now()): string {
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1)
  return cutoff.toISOString().slice(0, 10)
}

export function withHistory<T>(dir: string, operation: (db: SyncDatabase) => T): T {
  const path = join(dir, 'codex-history-v1.sqlite')
  closeSync(openSync(path, 'a', 0o600))
  hardenSqliteDatabaseFiles(path)
  const db = new SyncDatabase(path, { timeout: 2000 })
  try {
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL, cleared INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT UNIQUE NOT NULL,
        at INTEGER NOT NULL, day TEXT NOT NULL, model TEXT, effort TEXT, tier TEXT, agent TEXT,
        account TEXT, project TEXT, session TEXT, root TEXT,
        input INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL,
        reasoning INTEGER NOT NULL, costUsd REAL
      );
      CREATE INDEX IF NOT EXISTS events_day ON events(day);
    `)
    db.prepare('INSERT OR IGNORE INTO history VALUES (1,?,0)').run(randomUUID())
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

export function recordEvents(dir: string, events: CodexEvent[]): void {
  if (!events.length) {
    return
  }
  withHistory(dir, (db) =>
    transaction(db, () => {
      const min = Math.max(
        Date.parse(oldestDay()),
        Number(db.prepare('SELECT cleared FROM history').get()?.cleared) + 1
      )
      const max = Date.now() + 300_000
      const insert = db.prepare(`INSERT OR IGNORE INTO events
      (fingerprint,at,day,model,effort,tier,agent,account,project,session,root,input,cached,output,reasoning,costUsd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      for (const e of events) {
        if (!Number.isFinite(e.at) || e.at < min || e.at > max || !e.key) {
          continue
        }
        if (
          ![e.input, e.cached, e.output, e.reasoning].every(
            (n) => Number.isSafeInteger(n) && n >= 0
          )
        ) {
          continue
        }
        const fingerprint = createHash('sha256').update(e.key).digest('hex').slice(0, 32)
        insert.run(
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
          e.costUsd
        )
      }
    })
  )
}

export function historyGeneration(dir: string): string {
  return withHistory(dir, (db) =>
    String(db.prepare('SELECT generation FROM history').get()?.generation)
  )
}
