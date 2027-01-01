import type { CodexEvent } from '#shared/agent-usage/analytics/codex-history'
import { historyGeneration, recordEvents } from '../codex-history/events'
import { claudeHistoryEvent, estimateClaudeEventCost } from './history'
import type { ClaudeUsageParsedSourceTurn } from './transcript-record-parser'
import type { ClaudeUsagePersistedFile } from './types'

export function createClaudeHistoryBatch(
  dir: string,
  owners: ReadonlyMap<string, string>,
  projections: ReadonlyMap<string, ClaudeUsagePersistedFile>
) {
  let generation: string
  try {
    generation = historyGeneration(dir, 'claude')
  } catch {
    console.warn('[claude-usage] Could not open event history. Will retry on the next scan.')
    return null
  }
  const events: CodexEvent[] = []
  const corrections: CodexEvent[] = []
  const files: ClaudeUsagePersistedFile[] = []
  // A retained owner may sort after a newly discovered fork during backfill.
  const waiting = new Map<string, CodexEvent[]>()
  let failed = false

  function flush(complete = false): void {
    if (failed) {
      return
    }
    try {
      if (events.length) {
        recordEvents(dir, events, 'claude', { estimate: estimateClaudeEventCost })
        events.length = 0
      }
      if (corrections.length) {
        recordEvents(dir, corrections, 'claude', {
          correctionsOnly: true,
          estimate: estimateClaudeEventCost
        })
        corrections.length = 0
      }
      // A lost owner's pending copies have been re-read during reclaim before the final flush.
      if (complete || !waiting.size) {
        for (const file of files) {
          file.historyGeneration = generation
        }
        files.length = 0
      }
    } catch {
      failed = true
      console.warn('[claude-usage] Could not save event history. Will retry on the next scan.')
    }
  }

  return {
    generation,
    flush,
    record(turn: ClaudeUsageParsedSourceTurn, project: string | null, correction: boolean) {
      if (failed) {
        return
      }
      const event = claudeHistoryEvent(turn, project)
      if (!correction) {
        events.push(event)
        return
      }
      const owner = turn.dedupeKey && owners.get(turn.dedupeKey)
      if (owner && !projections.has(owner)) {
        const pending = waiting.get(owner) ?? []
        pending.push(event)
        waiting.set(owner, pending)
      } else {
        corrections.push(event)
      }
    },
    commitFile(file: ClaudeUsagePersistedFile) {
      if (failed) {
        return
      }
      for (const update of waiting.get(file.path) ?? []) {
        corrections.push(update)
      }
      waiting.delete(file.path)
      files.push(file)
      if (events.length + corrections.length >= 512) {
        flush()
      }
    }
  }
}
