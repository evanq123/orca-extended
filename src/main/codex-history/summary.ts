import { isAcpHistory } from '#shared/agent-usage/analytics/codex-history'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { z } from 'zod'
import type {
  HistoryCursor,
  UsageHistoryProvider
} from '#shared/agent-usage/analytics/codex-history'
import type SyncDatabase from '../sqlite/sync-database'
import { withHistory } from './events'
import { ANTIGRAVITY_WINDOW } from './identity'
import { readWindows } from './quota'

const count = lazyZodSchema(() => z.number().int().nonnegative())
const fingerprint = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{32}$/))
export const accountKey = lazyZodSchema(() => z.union([fingerprint, z.literal('unknown')]))
export const cursorSchema = lazyZodSchema(() =>
  z.object({ generation: z.string().uuid(), after: count })
)
const label = lazyZodSchema(() =>
  z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/)
    .nullable()
)
const group = lazyZodSchema(() =>
  z.object({
    day: z.iso.date(),
    saved: z.union([z.literal(0), z.literal(1)]).optional(),
    input: count,
    cached: count.nullable(),
    cacheWrite: count.nullable().optional(),
    cacheWrite1h: count.optional(),
    output: count,
    reasoning: count.nullable(),
    costUsd: z.number().nonnegative().nullable(),
    model: label,
    effort: label,
    tier: z.enum(['fast', 'standard']).nullable(),
    agent: z.enum(['parent', 'subagent']).nullable(),
    account: accountKey.nullable(),
    keys: z.string().regex(/^(?:[a-f0-9]{32},)*[a-f0-9]{32}$/)
  })
)
const windowSchema = lazyZodSchema(() =>
  z.object({
    account: accountKey,
    window: z.union([
      z.enum(['session', 'weekly', 'monthly', 'fableWeekly', 'unknown']),
      z.string().regex(ANTIGRAVITY_WINDOW)
    ]),
    source: z.enum(['cli', 'oauth', 'legacy']).optional(),
    minutes: z.number().nonnegative().nullable(),
    resetAt: count.nullable(),
    firstAt: count,
    lastAt: count,
    used: z.number().min(0).max(100),
    samples: count,
    incomplete: z.boolean(),
    pointsPerHour: z.number().nullable(),
    exhaustAt: count.nullable()
  })
)
const pageSize = 1000
export const pageSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      provider: z.enum(['claude', 'grok', 'antigravity']).optional(),
      source: z.string().uuid().optional(),
      cursor: cursorSchema,
      more: z.boolean(),
      groups: z.array(group.strict()).max(pageSize),
      windows: z.array(windowSchema.strict()).max(8192)
    })
    .strict()
)
export type SummaryGroup = z.infer<typeof group>

// Keep per-session labels and timestamps on the host. Only opaque fingerprints cross for deduplication.
const totals = `day,model,effort,tier,agent,account,sum(input) input,sum(cached) cached,
  sum(output) output,sum(reasoning) reasoning,
  CASE WHEN count(costUsd)=count(*) THEN sum(costUsd) END costUsd,
  group_concat(fingerprint) keys`
const by = 'day,model,effort,tier,agent,account'
const local = lazyZodSchema(() =>
  group.extend({
    project: z.string().nullable(),
    session: z.string().nullable(),
    root: z.string().nullable()
  })
)
function projection(provider: UsageHistoryProvider, saved: boolean) {
  return provider !== 'codex'
    ? `${totals}${saved ? ',saved' : ''},sum(cacheWrite) cacheWrite,sum(cacheWrite1h) cacheWrite1h`
    : totals
}

export function localGroups(db: SyncDatabase, provider: UsageHistoryProvider) {
  const saved = isAcpHistory(provider)
  return db
    .prepare(
      `SELECT ${projection(provider, saved)},project,session,root FROM events GROUP BY ${by},project,session,root${saved ? ',saved' : ''}`
    )
    .all()
    .map((row) => local.parse(row))
}

export function summaryPage(
  dir: string,
  previous: HistoryCursor | null,
  provider: UsageHistoryProvider = 'codex',
  includeSaved = false
) {
  const result = withHistory(
    dir,
    (db) => {
      const history = db.prepare('SELECT * FROM history').get()
      const saved = includeSaved && isAcpHistory(provider)
      // Older receivers validate strict v1 groups. Give each projection its own cursor.
      const archive = saved ? db.prepare('SELECT revision FROM acp_backfill').get() : null
      const generation = String(archive?.revision ?? history?.revision ?? history?.generation)
      const filter = isAcpHistory(provider) && !saved ? ' AND saved=0' : ''
      const source = String(history?.generation)
      const start = previous?.generation === generation ? previous.after : 0
      const bounds = db
        .prepare(`SELECT seq FROM events WHERE seq>?${filter} ORDER BY seq LIMIT ?`)
        .all(start, pageSize + 1)
      const after = Number(bounds[Math.min(bounds.length, pageSize) - 1]?.seq ?? start)
      const groups = db
        .prepare(
          `SELECT ${projection(provider, saved)} FROM events WHERE seq>? AND seq<=?${filter} GROUP BY ${by}${saved ? ',saved' : ''}`
        )
        .all(start, after)
      return { generation, after, groups, source, more: bounds.length > pageSize }
    },
    provider
  )
  const { generation, after, groups, more } = result
  return pageSchema.parse({
    version: 1,
    ...(provider !== 'codex' ? { provider, source: result.source } : {}),
    cursor: { generation, after },
    groups,
    more,
    windows: more ? [] : readWindows(dir, provider, true)
  })
}
