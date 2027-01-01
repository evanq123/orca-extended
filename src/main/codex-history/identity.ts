import { createHash } from 'node:crypto'

export const CODEX_QUOTA_HISTORY_FILE = 'codex-quota-history.sqlite'
export const CLAUDE_QUOTA_HISTORY_FILE = 'claude-quota-history.sqlite'

export function opaqueAccount(raw: string): string {
  return createHash('sha256').update('codex-account-v1:').update(raw).digest('hex').slice(0, 32)
}

export function opaqueClaudeAccount(raw: string): string {
  return createHash('sha256').update('claude-account-v1:').update(raw).digest('hex').slice(0, 32)
}
