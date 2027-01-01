import { join } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'

/** GEMINI_HOME of Orca's managed Antigravity chat, under the host's state directory. */
export const ANTIGRAVITY_CHAT_HOME_FOLDER = 'antigravity-chat'

/** Under Orca's data folder: new chats on any method but a Google account run here. */
export const ANTIGRAVITY_AGY_CHAT_HOME_FOLDER = 'antigravity-api-v2'
export const ANTIGRAVITY_UPSTREAM_CHAT_HOME_FOLDER = 'antigravity-agy-chat'
export const ANTIGRAVITY_CHAT_HOME_FOLDERS: readonly string[] = [
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  ANTIGRAVITY_UPSTREAM_CHAT_HOME_FOLDER,
  ANTIGRAVITY_CHAT_HOME_FOLDER
]

/** The managed server's transcripts, outside the CLI's ~/.gemini tree that history scans by default. */
export function antigravityChatBrainDir(stateDirectory: string): string {
  return join(stateDirectory, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME, 'brain')
}
