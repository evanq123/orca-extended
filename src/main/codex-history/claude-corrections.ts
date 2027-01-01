import { randomUUID } from 'node:crypto'
import type { CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import type SyncDatabase from '../sqlite/sync-database'

// A streaming response may be completed in a copy of the transcript. Its owner keeps attribution.
export function correctionWriter(
  db: SyncDatabase,
  estimate?: (event: CodexEvent) => number | null
) {
  const read = db.prepare(
    'SELECT input,cached,cacheWrite,cacheWrite1h,output,model,tier FROM events WHERE fingerprint=?'
  )
  const update = db.prepare(
    'UPDATE events SET input=?,cached=?,cacheWrite=?,cacheWrite1h=?,output=?,costUsd=? WHERE fingerprint=?'
  )
  let invalidated = false
  return (key: string, next: CodexEvent) => {
    const prior = read.get(key)
    if (!prior) {
      return
    }
    const raw = Math.max(
      Number(prior.input) - Number(prior.cached) - Number(prior.cacheWrite),
      next.input - (next.cached ?? 0) - (next.cacheWrite ?? 0)
    )
    const cached = Math.max(Number(prior.cached), next.cached ?? 0)
    const cacheWrite = Math.max(Number(prior.cacheWrite), next.cacheWrite ?? 0)
    const cacheWrite1h = Math.max(Number(prior.cacheWrite1h), next.cacheWrite1h ?? 0)
    const output = Math.max(Number(prior.output), next.output)
    const input = raw + cached + cacheWrite
    if (input === prior.input && output === prior.output && cacheWrite1h === prior.cacheWrite1h) {
      return
    }
    const cost = estimate?.({
      ...next,
      input,
      cached,
      cacheWrite,
      cacheWrite1h,
      output,
      model: typeof prior.model === 'string' ? prior.model : null,
      tier: prior.tier === 'fast' || prior.tier === 'standard' ? prior.tier : null
    })
    update.run(input, cached, cacheWrite, cacheWrite1h, output, cost ?? null, key)
    if (!invalidated) {
      // Refresh already exported sums without forcing another full transcript scan.
      db.prepare('UPDATE history SET revision=?').run(randomUUID())
      invalidated = true
    }
  }
}
