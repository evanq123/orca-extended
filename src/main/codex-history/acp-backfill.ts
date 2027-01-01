import { lstat } from 'node:fs/promises'
import type { AcpHistoryProvider } from '#shared/agent-usage/analytics/codex-history'
import {
  historyPath,
  oldestDay,
  recordEvents,
  rememberCutoff,
  trackingSince,
  withHistory
} from './events'
import { savedUsageRoots, scanSavedUsage } from './acp-saved-usage'

/** Run on the usage worker. Neither the database nor a write transaction stays open during discovery. */
export async function backfillAcpHistory(
  dir: string,
  provider: AcpHistoryProvider,
  progress: (n: number) => void,
  serverTracking = false,
  roots = savedUsageRoots(dir, provider)
): Promise<void> {
  if (!serverTracking && !(await lstat(historyPath(dir, provider)).catch(() => null))?.isFile()) {
    return
  }
  const permit = withHistory(
    dir,
    (db) => {
      const since = serverTracking ? 0 : trackingSince(db)
      if (since === null) {
        return
      }
      const state = db.prepare('SELECT generation, cleared FROM history').get()
      if (!state || state.cleared !== 0) {
        return
      }
      rememberCutoff(db, serverTracking ? Date.now() : since)
      // The first Antigravity importer missed isolated session slots and alternate managed homes.
      // Keep the original consent boundary. A new revision makes peers replace their old totals.
      const coverage = provider === 'antigravity' ? 2 : 1
      const pending = db
        .prepare('SELECT cutoff FROM acp_backfill WHERE revision IS NULL OR coverage<?')
        .get(coverage)
      if (!pending) {
        return
      }
      return {
        coverage,
        since,
        cutoff: Number(pending.cutoff),
        generation: String(state.generation)
      }
    },
    provider
  )
  if (!permit) {
    return
  }
  const { events, incomplete } = await scanSavedUsage(
    provider,
    roots,
    Date.parse(oldestDay()),
    permit.cutoff,
    progress
  )
  recordEvents(dir, events, provider, { serverTracking, backfill: { ...permit, incomplete } })
}
