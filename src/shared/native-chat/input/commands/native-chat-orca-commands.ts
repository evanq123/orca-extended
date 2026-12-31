// Orca's own `/resume`, `/usage`, `/fork` and `/rename` rows, shared by desktop and phone; each client words them.

import type { SlashCommandSuggestion } from './native-chat-slash-commands'
import { normalizeAgentSessionConversationName } from '../../../agent-session/conversation-naming/agent-session-conversation-name'

export type ChatRenameCommand = { kind: 'edit' | 'auto' | 'empty' } | { kind: 'name'; name: string }

export function parseChatRename(draft: string): ChatRenameCommand | null {
  const match = /^\/rename(?:\s+([\s\S]*))?$/i.exec(draft.trim())
  if (!match) {
    return null
  }
  if (!match[1]) {
    return { kind: 'edit' }
  }
  if (match[1].toLowerCase() === 'auto') {
    return { kind: 'auto' }
  }
  const name = normalizeAgentSessionConversationName(match[1])
  return name ? { kind: 'name', name } : { kind: 'empty' }
}

export const NATIVE_CHAT_RESUME_COMMAND = 'resume'

/** Replace the agent's /resume catalog entry with Orca's, and its /usage and /fork with Orca's
 *  where this chat runs them (a description is given). */
export function withNativeChatOrcaCommands(
  commands: readonly SlashCommandSuggestion[],
  copy: {
    resume: string
    resumeArgumentHint?: string
    usage?: string
    fork?: string
    rename?: string
  }
): SlashCommandSuggestion[] {
  const resume: SlashCommandSuggestion = {
    name: NATIVE_CHAT_RESUME_COMMAND,
    description: copy.resume,
    ...(copy.resumeArgumentHint ? { argumentHint: copy.resumeArgumentHint } : {}),
    // OpenCode's session picker is /sessions; chats reach theirs through this row.
    aliases: ['sessions'],
    orcaOwned: true
  }
  let rows = [...commands]
  for (const name of ['usage', 'fork', 'rename'] as const) {
    const description = copy[name]
    if (description !== undefined) {
      rows = [
        {
          name,
          description,
          orcaOwned: true,
          ...(name === 'rename' ? { argumentHint: '[title | auto]' } : {})
        },
        ...rows.filter((command) => command.name.toLowerCase() !== name)
      ]
    }
  }
  const at = rows.findIndex(({ name }) => name === NATIVE_CHAT_RESUME_COMMAND)
  return at === -1 ? [...rows, resume] : [...rows.slice(0, at), resume, ...rows.slice(at)]
}
