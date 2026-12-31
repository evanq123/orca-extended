import type { SessionOptionSelectChoice } from '../native-chat-session-options'
import { readableModelId } from './native-chat-model-choice-labels'

/** Details distinguish catalog rows which share the same visible model name. */
export function nativeChatModelDuplicateNameDetails(
  rows: readonly SessionOptionSelectChoice[],
  name: (choice: SessionOptionSelectChoice) => string
): ReadonlyMap<string, string> {
  const details = new Map<string, string>()
  for (const group of Map.groupBy(rows, name).values()) {
    if (group.length < 2) {
      continue
    }
    const seen = new Set<string>()
    for (const row of group) {
      const detail = readableModelId(row.description?.trim() || row.value)
      details.set(row.value, detail)
      seen.add(detail)
    }
    if (seen.size < group.length) {
      for (const row of group) {
        details.set(row.value, readableModelId(row.value))
      }
    }
  }
  return details
}
