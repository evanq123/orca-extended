import { createHash } from 'node:crypto'

export const CODEX_QUOTA_HISTORY_FILE = 'codex-quota-history.sqlite'
export const CLAUDE_QUOTA_HISTORY_FILE = 'claude-quota-history.sqlite'

export function opaqueAccount(raw: string): string {
  return createHash('sha256').update('codex-account-v1:').update(raw).digest('hex').slice(0, 32)
}

export function opaqueClaudeAccount(raw: string): string {
  return createHash('sha256').update('claude-account-v1:').update(raw).digest('hex').slice(0, 32)
}

export const GROK_QUOTA_HISTORY_FILE = 'grok-quota-history.sqlite'
export const ANTIGRAVITY_QUOTA_HISTORY_FILE = 'antigravity-quota-history.sqlite'

export function opaqueGrokAccount(raw: string): string {
  return createHash('sha256').update('grok-account-v1:').update(raw).digest('hex').slice(0, 32)
}

export function opaqueAntigravityAccount(raw: string): string {
  return createHash('sha256')
    .update('antigravity-account-v1:')
    .update(raw)
    .digest('hex')
    .slice(0, 32)
}

export const ANTIGRAVITY_WINDOW =
  /^(?:(?:gemini|3p)-(?:5h|weekly)|pool-[a-f0-9]{16}-(?:5h|weekly|unknown))$/

// Keep provider-defined names and arbitrary bucket IDs off the worker and sync wire.
export function antigravityWindowId(id: string, minutes: number, group?: string): string {
  const suffix = minutes === 300 ? '5h' : minutes === 10_080 ? 'weekly' : 'unknown'
  if (ANTIGRAVITY_WINDOW.test(id) && id.endsWith(`-${suffix}`)) {
    return id
  }
  const alias = createHash('sha256')
    .update('antigravity-bucket-v1:')
    .update(JSON.stringify([group ?? null, id]))
    .digest('hex')
    .slice(0, 16)
  return `pool-${alias}-${suffix}`
}
