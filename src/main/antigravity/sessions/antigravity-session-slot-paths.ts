// Shared by the session store and the usage worker. Keep discovery independent of login and host state.
import { join, win32 } from 'node:path'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'

export const antigravitySessionSlotsRoot = (dataDirectory: string): string =>
  join(dataDirectory, 'agy-sessions')

export type AntigravitySlotRootOptions = { userHome?: string; platform?: NodeJS.Platform }

export function antigravitySessionSlotRoots(
  dataDir: string,
  options?: AntigravitySlotRootOptions
): string[] {
  const primary = antigravitySessionSlotsRoot(dataDir)
  const plat = options?.platform ?? process.platform
  const home = options?.userHome ?? antigravityUserHome(process.env, plat)
  if (plat !== 'win32' || !home) {
    return [primary]
  }
  const geminiDir = win32.join(home, '.gemini')
  const fallback = win32.join(geminiDir, 'sessions')
  return win32.isAbsolute(win32.relative(geminiDir, primary)) ? [primary, fallback] : [primary]
}
