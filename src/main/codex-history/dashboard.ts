import { isAcpHistory } from '#shared/agent-usage/analytics/codex-history'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { z } from 'zod'
import type {
  UsageHistoryProvider,
  HistoryHost,
  HistoryState,
  CodexWindow,
  SyncTarget
} from '#shared/agent-usage/analytics/codex-history'
import type SyncDatabase from '../sqlite/sync-database'
import {
  historyPath,
  oldestDay,
  rememberCutoff,
  trackingSince,
  transaction,
  withHistory
} from './events'
import { clearWindows, isWindow, readWindows } from './quota'
import { accountKey, cursorSchema, localGroups, pageSchema, type SummaryGroup } from './summary'

type Pair = { id: string; name: string; createdAt: number; pairingRevision?: number }
const id = lazyZodSchema(() => z.string().min(1).max(512))
const target = lazyZodSchema(() =>
  z.object({ id, consent: z.string().uuid(), cursor: cursorSchema.nullable() })
)
const command = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('read'), scope: id }),
    z.object({ kind: z.literal('clear') }),
    z.object({ kind: z.literal('tracking'), enabled: z.boolean() }),
    z.object({ kind: z.literal('enable'), id, enabled: z.boolean() }),
    z.object({
      kind: z.literal('link'),
      id,
      account: accountKey,
      localAccount: accountKey.nullable()
    }),
    z.object({ kind: z.literal('receive'), target, pages: z.array(pageSchema).min(1) }),
    z.object({ kind: z.literal('revoke'), target })
  ])
)

function setup(db: SyncDatabase, provider: UsageHistoryProvider): void {
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS peers (
      id TEXT PRIMARY KEY, revision REAL NOT NULL, consent TEXT NOT NULL,
      generation TEXT, position INTEGER, synced INTEGER, windows TEXT
      ${provider !== 'codex' ? ', source TEXT' : ''}
    );
    CREATE TABLE IF NOT EXISTS summaries (
      host TEXT REFERENCES peers(id) ON DELETE CASCADE, day TEXT, payload TEXT
    );
    CREATE INDEX IF NOT EXISTS summaries_host ON summaries(host);
    CREATE INDEX IF NOT EXISTS summaries_day ON summaries(day);
    CREATE TABLE IF NOT EXISTS links (
      host TEXT REFERENCES peers(id) ON DELETE CASCADE, account TEXT, destination TEXT,
      PRIMARY KEY(host,account)
    );
  `)
}
export function forgetHost(
  dir: string,
  id: string,
  provider: UsageHistoryProvider = 'codex'
): void {
  if (!existsSync(historyPath(dir, provider))) {
    return
  }
  withHistory(
    dir,
    (db) => {
      setup(db, provider)
      db.prepare('DELETE FROM peers WHERE id=?').run(id)
    },
    provider
  )
}

function sameCursor(a: SyncTarget['cursor'], b: SyncTarget['cursor']): boolean {
  return a?.generation === b?.generation && a?.after === b?.after
}

function validPage(page: z.infer<typeof pageSchema>, provider: UsageHistoryProvider) {
  if (
    !page.windows.every(
      (row) =>
        isWindow(provider, row.window) && (isAcpHistory(provider) || row.source === undefined)
    )
  ) {
    return false
  }
  if (provider === 'codex') {
    return (
      !page.provider &&
      !page.source &&
      page.groups.every(
        (row) =>
          row.saved === undefined &&
          row.cached !== null &&
          row.reasoning !== null &&
          row.cacheWrite === undefined &&
          row.cacheWrite1h === undefined
      )
    )
  }
  return (
    page.provider === provider &&
    !!page.source &&
    (provider !== 'antigravity' || page.windows.every((w) => w.source !== 'oauth')) &&
    page.groups.every(
      (row) =>
        row.cacheWrite !== undefined &&
        row.cacheWrite1h !== undefined &&
        row.cacheWrite1h <= (row.cacheWrite ?? 0) &&
        (isAcpHistory(provider) || row.saved === undefined) &&
        (row.saved !== 1 ||
          (row.account === null &&
            row.tier === null &&
            row.agent === null &&
            row.effort === null &&
            row.costUsd === null)) &&
        (provider === 'antigravity' && row.saved === 1
          ? row.cacheWrite === null && row.reasoning === null
          : (row.cacheWrite ?? 0) + (row.cached ?? 0) <= row.input) &&
        (isAcpHistory(provider)
          ? (row.reasoning ?? 0) <= row.output && row.cacheWrite1h === 0
          : row.cached !== null && row.cacheWrite !== null && row.reasoning === 0)
    )
  )
}

function receive(
  db: SyncDatabase,
  peer: SyncTarget,
  pages: z.infer<typeof pageSchema>[],
  provider: UsageHistoryProvider
): void {
  const { source } = pages[0]
  const generation = pages[0].cursor.generation
  if (pages.some((page) => page.source !== source || !validPage(page, provider))) {
    throw new Error('Invalid usage history source')
  }
  let after = 0
  if (peer.cursor?.generation === generation) {
    after = peer.cursor.after
  } else {
    db.prepare('DELETE FROM summaries WHERE host=?').run(peer.id)
    // Streaming corrections invalidate the totals, but keep links to the same source.
    if (
      !source ||
      db.prepare('SELECT source FROM peers WHERE id=?').get(peer.id)?.source !== source
    ) {
      db.prepare('DELETE FROM links WHERE host=?').run(peer.id)
      if (source) {
        db.prepare('UPDATE peers SET source=? WHERE id=?').run(source, peer.id)
      }
    }
  }
  const insert = db.prepare('INSERT INTO summaries VALUES (?,?,?)')
  const cutoff = oldestDay()
  for (const [index, page] of pages.entries()) {
    const hasNext = index < pages.length - 1
    if (
      page.cursor.generation !== generation ||
      page.more !== hasNext ||
      page.cursor.after < after ||
      (page.more && page.cursor.after === after)
    ) {
      throw new Error('Incomplete usage snapshot')
    }
    after = page.cursor.after
    for (const row of page.groups) {
      if (row.day >= cutoff) {
        insert.run(peer.id, row.day, JSON.stringify(row))
      }
    }
  }
  db.prepare('UPDATE peers SET generation=?,position=?,synced=?,windows=? WHERE id=?').run(
    generation,
    after,
    Date.now(),
    JSON.stringify(pages.at(-1)!.windows),
    peer.id
  )
}

function peerTarget(db: SyncDatabase, id: string): SyncTarget | null {
  const peer = db.prepare('SELECT consent,generation,position FROM peers WHERE id=?').get(id)
  return peer
    ? {
        id,
        consent: String(peer.consent),
        cursor: peer.generation
          ? { generation: String(peer.generation), after: Number(peer.position) }
          : null
      }
    : null
}

function readDashboard(
  db: SyncDatabase,
  pairs: Pair[],
  scope: string,
  localWindows: CodexWindow[],
  provider: UsageHistoryProvider
): HistoryState {
  const result: HistoryState = {
    ...(isAcpHistory(provider)
      ? {
          trackingEnabled: trackingSince(db) !== null,
          backfillIncomplete:
            db.prepare('SELECT incomplete FROM acp_backfill').get()?.incomplete === 1
        }
      : {}),
    partial: false,
    hosts: [],
    days: [],
    windows: [],
    links: {},
    targets: []
  }
  for (const row of db.prepare('SELECT * FROM links').all()) {
    result.links[JSON.stringify([row.host, row.account])] = String(row.destination)
  }
  const seen = new Set<string>()
  const windows = new Map<string, HistoryState['windows'][number]>()
  const add = (
    host: HistoryHost,
    groups: (SummaryGroup & {
      project?: string | null
      session?: string | null
      root?: string | null
    })[],
    readings: CodexWindow[]
  ) => {
    result.hosts.push(host)
    const ids = new Set<string>()
    const mapAccount = (account: string | null) => {
      if (account && account !== 'unknown') {
        ids.add(account)
      }
      return scope === 'all'
        ? (result.links[JSON.stringify([host.id, account])] ?? account)
        : account
    }
    const included = scope === 'all' || scope === host.id
    for (const { keys, ...row } of groups) {
      const account = mapAccount(row.account)
      if (!included) {
        continue
      }
      const fingerprints = keys.split(',')
      if (scope === 'all') {
        if (fingerprints.some((key) => seen.has(key))) {
          // Never prorate token counts across a partially duplicated aggregate.
          if (fingerprints.some((key) => !seen.has(key))) {
            result.partial = true
          }
          continue
        }
        for (const key of fingerprints) {
          seen.add(key)
        }
      }
      result.days.push({
        project: null,
        session: null,
        root: null,
        ...row,
        account,
        host: host.id,
        count: fingerprints.length
      })
    }
    for (const reading of readings) {
      const account = mapAccount(reading.account) ?? 'unknown'
      if (!included) {
        continue
      }
      const pool = account === 'unknown' ? host.id : account
      const period = reading.resetAt
      const bucket = period === null ? reading.firstAt : Math.floor(period / 60_000)
      const key = (at: number) => JSON.stringify([pool, reading.window, reading.minutes, at])
      const match =
        period === null
          ? undefined
          : [bucket, bucket - 1, bucket + 1].find((at) => {
              const reset = windows.get(key(at))?.resetAt
              return reset != null && Math.abs(reset - period) < 60_000
            })
      const cycle = key(match ?? bucket)
      const old = windows.get(cycle)
      if (!old || reading.lastAt > old.lastAt) {
        windows.set(cycle, { ...reading, account, host: host.id })
      }
    }
    host.accounts = [...ids].sort()
  }
  add(
    {
      id: 'local',
      name: 'This computer',
      enabled: true,
      status: 'live',
      syncedAt: Date.now(),
      accounts: []
    },
    localGroups(db, provider),
    localWindows
  )
  for (const { id, name } of pairs) {
    const saved = peerTarget(db, id)
    if (saved) {
      result.targets.push(saved)
    }
    const row = db.prepare('SELECT synced, windows FROM peers WHERE id=?').get(id)
    const syncedAt = row?.synced ? Number(row.synced) : null
    const groups = db
      .prepare('SELECT payload FROM summaries WHERE host=?')
      .all(id)
      .map((r) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only strict pageSchema groups are persisted.
        return JSON.parse(String(r.payload)) as SummaryGroup
      })
    add(
      {
        id,
        name,
        enabled: !!saved,
        status: syncedAt ? 'cached' : saved ? 'offline' : 'disabled',
        syncedAt,
        accounts: []
      },
      groups,
      row?.windows ? pageSchema.shape.windows.parse(JSON.parse(String(row.windows))) : []
    )
  }
  result.windows = [...windows.values()]
  return result
}

export function dashboard(
  dir: string,
  pairs: Pair[],
  request: unknown,
  provider: UsageHistoryProvider = 'codex'
): HistoryState | void {
  const op = command.parse(request)
  if (op.kind === 'clear') {
    clearWindows(dir, provider)
  }
  return withHistory(
    dir,
    (db) => {
      setup(db, provider)
      return transaction(db, () => {
        const revisions = new Map(pairs.map((p) => [p.id, p.pairingRevision ?? p.createdAt]))
        const cutoff = oldestDay()
        db.prepare('DELETE FROM summaries WHERE day<?').run(cutoff)
        for (const row of db.prepare('SELECT * FROM peers').all()) {
          const host = String(row.id)
          if (revisions.get(host) !== row.revision) {
            db.prepare('DELETE FROM peers WHERE id=?').run(host)
          } else if (row.windows) {
            const prior = pageSchema.shape.windows.parse(JSON.parse(String(row.windows)))
            const kept = prior.filter((w) => w.lastAt >= Date.parse(cutoff))
            if (kept.length !== prior.length) {
              db.prepare('UPDATE peers SET windows=? WHERE id=?').run(JSON.stringify(kept), host)
            }
          }
        }
        switch (op.kind) {
          case 'read':
            return readDashboard(
              db,
              pairs,
              op.scope,
              readWindows(dir, provider, !isAcpHistory(provider) || trackingSince(db) !== null),
              provider
            )
          case 'tracking': {
            if (!isAcpHistory(provider)) {
              throw new Error('Use the transcript scanner to control tracking')
            }
            // Remember the first opt-in even when the user switches tracking off before a scan.
            const cutoff = trackingSince(db) ?? (op.enabled ? Date.now() : null)
            if (cutoff !== null) {
              rememberCutoff(db, cutoff)
            }
            db.prepare(
              'UPDATE history SET trackingSince=CASE WHEN ? THEN coalesce(trackingSince,?) ELSE NULL END'
            ).run(op.enabled ? 1 : 0, cutoff)
            return undefined
          }
          case 'clear':
            db.exec('DELETE FROM events; DELETE FROM peers;')
            if (provider === 'claude') {
              db.exec('UPDATE history SET revision=NULL')
            }
            if (isAcpHistory(provider)) {
              db.exec('DELETE FROM acp_backfill')
            }
            db.prepare('UPDATE history SET cleared=?,generation=?').run(Date.now(), randomUUID())
            return undefined
          case 'enable': {
            const revision = revisions.get(op.id)
            if (revision === undefined) {
              throw new Error('Host no longer paired')
            }
            if (op.enabled) {
              db.prepare('INSERT OR IGNORE INTO peers(id,revision,consent) VALUES(?,?,?)').run(
                op.id,
                revision,
                randomUUID()
              )
            } else {
              db.prepare('DELETE FROM peers WHERE id=?').run(op.id)
            }
            return undefined
          }
          case 'link':
            if (op.account === 'unknown' || op.localAccount === 'unknown') {
              throw new Error('Unknown usage account')
            }
            if (op.localAccount) {
              db.prepare('INSERT OR REPLACE INTO links VALUES (?,?,?)').run(
                op.id,
                op.account,
                op.localAccount
              )
            } else {
              db.prepare('DELETE FROM links WHERE host=? AND account=?').run(op.id, op.account)
            }
            return undefined
          case 'receive':
          case 'revoke': {
            const current = peerTarget(db, op.target.id)
            if (
              current?.consent !== op.target.consent ||
              !sameCursor(current.cursor, op.target.cursor)
            ) {
              throw new Error(
                provider === 'codex'
                  ? 'Stale Codex usage request'
                  : provider === 'claude'
                    ? 'Stale Claude usage request'
                    : 'Stale usage request'
              )
            }
            if (op.kind === 'receive') {
              receive(db, current, op.pages, provider)
            } else {
              db.prepare('DELETE FROM peers WHERE id=?').run(current.id)
            }
            return undefined
          }
        }
      })
    },
    provider
  )
}
