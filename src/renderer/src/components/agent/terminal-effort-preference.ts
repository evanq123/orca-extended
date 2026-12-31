import { terminalRangeForModel } from '#shared/agent-launch/picker/agent-launch-picker-catalog'
import type {
  AgentPickerEntry,
  AgentPickerDraft
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import {
  allowsExactEffort,
  isNumericEffort
} from '#shared/agent-session/options/model-catalog/terminal-effort-range'

/** Restore only on a deliberate terminal model pick. Never rewrite Arguments or a live ACP chat. */
export function withTerminalEffortPreference(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  edit: AgentPickerEdit
): AgentPickerEdit {
  if (entry.textGeneration || draft.surface !== 'terminal' || edit.kind !== 'choice') {
    return edit
  }
  const patch = edit.patch
  const model = patch.model ?? draft.choices.model ?? entry.terminal.model
  const range = model && terminalRangeForModel(entry, model)
  const previous = draft.choices.options?.effort ?? entry.terminal.options?.effort
  const requested = patch.options?.effort
  let remembered: string | null = null
  if (range && model && patch.model !== null) {
    const key = `orca.terminal-effort.v1.${JSON.stringify([
      entry.draftTarget?.executionHostId ?? entry.ownerKey ?? 'local',
      entry.agent,
      model
    ])}`
    try {
      if (requested !== undefined) {
        if (isNumericEffort(requested) && allowsExactEffort(range, Number(requested))) {
          localStorage.setItem(key, requested)
        } else {
          localStorage.removeItem(key)
        }
      } else if (patch.model) {
        const value = localStorage.getItem(key)
        if (isNumericEffort(value) && allowsExactEffort(range, Number(value))) {
          remembered = value
        }
      }
    } catch {
      // A disabled preference store must not block an explicit pick.
    }
  }
  if (
    requested !== undefined ||
    patch.model === undefined ||
    (!remembered && !isNumericEffort(previous))
  ) {
    return edit
  }
  return { kind: 'choice', patch: { ...patch, options: { ...patch.options, effort: remembered } } }
}
