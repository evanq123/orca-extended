import { extractString } from '../../shared/text/trimmed-string'
import { asPlainRecord, isPlainRecord } from '#shared/validation/plain-record'
import { opaqueAccount } from '../codex-history/identity'
import {
  buildCodexUsageEventKey,
  normalizeRawUsage,
  resolveCodexUsageDelta,
  type CodexUsageRawUsage
} from './codex-usage-token-delta'
import { LONG_CONTEXT_THRESHOLD_TOKENS, labelCodexModelForTier } from './codex-model-pricing'
import type { CodexUsageParsedEvent } from './types'

type CodexUsageRawRecord = {
  timestamp?: string
  type?: string
  payload?: Record<string, unknown>
}

export type CodexUsageParseContext = {
  sessionId: string
  rootSessionId: string | null
  sessionCwd: string | null
  currentCwd: string | null
  currentModel: string | null
  currentTurnId?: string | null
  currentServiceTier?: string | null
  settingsServiceTier?: string | null
  currentEffort?: string | null
  settingsEffort?: string | null
  agent?: CodexUsageParsedEvent['agent']
  previousTotals: CodexUsageRawUsage | null
  totalOnlyBaselinePending?: boolean
}

function extractModel(value: unknown): string | null {
  const record = asPlainRecord(value)
  const info = asPlainRecord(record?.info)
  return (
    extractString(record?.model) ??
    extractString(record?.model_name) ??
    extractString(info?.model) ??
    extractString(info?.model_name) ??
    extractString(asPlainRecord(info?.metadata)?.model) ??
    extractString(asPlainRecord(record?.metadata)?.model) ??
    extractString(asPlainRecord(asPlainRecord(record?.collaboration_mode)?.settings)?.model)
  )
}

function extractEffort(record: Record<string, unknown>): string | null {
  const settings = asPlainRecord(asPlainRecord(record.collaboration_mode)?.settings)
  return (
    extractString(record.effort) ??
    extractString(record.reasoning_effort) ??
    extractString(record.model_reasoning_effort) ??
    extractString(settings?.reasoning_effort)
  )
}

function extractServiceTier(record: Record<string, unknown>): string | null {
  if (!('service_tier' in record)) {
    return null
  }
  return extractString(record.service_tier)?.toLowerCase() ?? 'standard'
}

function eventTier(tier: string | null | undefined): CodexUsageParsedEvent['tier'] {
  if (tier === 'priority' || tier === 'fast') {
    return 'fast'
  }
  return tier === 'standard' || tier === 'default' ? 'standard' : null
}

// Homes share history and a thread can switch logins. Only use identity on the usage record itself.
function eventAccount(record: Record<string, unknown>): string | null {
  const user = extractString(record.chatgpt_user_id) ?? extractString(record.user_id)
  const workspace =
    extractString(record.chatgpt_account_id) ?? extractString(record.workspace_account_id)
  return user && workspace ? opaqueAccount(JSON.stringify([user, workspace])) : null
}

function readSessionMeta(meta: Record<string, unknown>, context: CodexUsageParseContext): void {
  // A fork may include another session_meta from the copied history.
  if (context.agent) {
    return
  }
  const id = extractString(meta.id)
  const root = extractString(meta.session_id)
  const source = asPlainRecord(meta.source)
  const child = source?.subagent ?? source?.subAgent
  const spawn = asPlainRecord(asPlainRecord(child)?.thread_spawn)
  const isChild =
    child != null ||
    meta.source === 'subagent' ||
    meta.thread_source === 'subagent' ||
    meta.threadSource === 'subagent' ||
    (root && id && root !== id)
  context.agent = isChild ? 'subagent' : 'parent'
  context.sessionId = id ?? context.sessionId
  // A legacy subagent may name itself as the root. Only depth one identifies the root from a parent.
  context.rootSessionId = isChild && root === id ? null : root
  if (spawn?.depth === 1) {
    context.rootSessionId ??= extractString(spawn.parent_thread_id)
  }
  context.sessionCwd = extractString(meta.cwd)
  context.currentCwd ??= context.sessionCwd
  context.currentModel ??= extractModel(meta)
}

export function parseCodexUsageRecord(
  line: string,
  context: CodexUsageParseContext
): CodexUsageParsedEvent | null {
  // Skip large tool results, but keep escaped spellings of any ASCII record type.
  if (!/"(?:session_meta|turn_context|thread_settings_applied|token_count)"|\\u00/.test(line)) {
    return null
  }
  let parsed: CodexUsageRawRecord
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }

  if (!parsed?.type || !isPlainRecord(parsed.payload)) {
    return null
  }

  if (parsed.type === 'session_meta') {
    readSessionMeta(parsed.payload, context)
    return null
  }

  if (parsed.type === 'turn_context') {
    context.currentTurnId = extractString(parsed.payload.turn_id)
    context.currentCwd =
      extractString(parsed.payload.cwd) ?? context.currentCwd ?? context.sessionCwd
    context.currentModel = extractModel(parsed.payload) ?? context.currentModel
    context.currentEffort = extractEffort(parsed.payload) ?? context.settingsEffort
    context.currentServiceTier = extractServiceTier(parsed.payload) ?? context.settingsServiceTier
    return null
  }

  if (parsed.type === 'event_msg' && parsed.payload.type === 'thread_settings_applied') {
    // A fork writes its own snapshot after the copied history, so the latest one always applies.
    const settings = asPlainRecord(parsed.payload.thread_settings)
    if (settings) {
      // A settings snapshot without a tier explicitly restores standard pricing.
      context.settingsServiceTier = extractServiceTier(settings) ?? 'standard'
      context.currentServiceTier = context.settingsServiceTier
      context.settingsEffort = extractEffort(settings)
      context.currentEffort = context.settingsEffort ?? context.currentEffort
      context.currentModel = extractModel(settings) ?? context.currentModel
      context.currentCwd = extractString(settings.cwd) ?? context.currentCwd
    }
    return null
  }

  if (
    parsed.type !== 'event_msg' ||
    parsed.payload.type !== 'token_count' ||
    typeof parsed.timestamp !== 'string'
  ) {
    return null
  }

  return parseTokenCount(parsed.payload, parsed.timestamp, context)
}

function parseTokenCount(
  payload: Record<string, unknown>,
  timestamp: string,
  context: CodexUsageParseContext
): CodexUsageParsedEvent | null {
  const record = payload.info
  if (!isPlainRecord(record)) {
    // Rate-limit updates legitimately emit token_count records with null info.
    return null
  }

  const totalUsage = normalizeRawUsage(record.total_token_usage)
  const lastUsage = normalizeRawUsage(record.last_token_usage)
  if (context.totalOnlyBaselinePending) {
    context.totalOnlyBaselinePending = false
    if (totalUsage && !lastUsage && !context.previousTotals) {
      context.previousTotals = totalUsage
      return null
    }
  }
  const resolvedUsage = resolveCodexUsageDelta(totalUsage, lastUsage, context.previousTotals)
  if (!resolvedUsage) {
    return null
  }
  if (resolvedUsage.kind === 'baseline') {
    context.previousTotals = resolvedUsage.nextTotals
    return null
  }

  const cachedInputTokens = Math.min(
    resolvedUsage.delta.cachedInputTokens,
    resolvedUsage.delta.inputTokens
  )
  const delta = {
    ...resolvedUsage.delta,
    cachedInputTokens,
    cacheWriteTokens: Math.min(
      resolvedUsage.delta.cacheWriteTokens,
      resolvedUsage.delta.inputTokens - cachedInputTokens
    )
  }

  if (
    delta.inputTokens === 0 &&
    delta.cachedInputTokens === 0 &&
    delta.outputTokens === 0 &&
    delta.reasoningOutputTokens === 0 &&
    delta.totalTokens === 0
  ) {
    return null
  }

  context.previousTotals = resolvedUsage.nextTotals

  // Price long context per request; total-only deltas may span several requests.
  const isLongContext = lastUsage !== null && delta.inputTokens > LONG_CONTEXT_THRESHOLD_TOKENS
  const resolvedModel = extractModel(payload) ?? context.currentModel
  const hasInferredPricing = resolvedModel === null
  const tier =
    extractServiceTier(record) ?? extractServiceTier(payload) ?? context.currentServiceTier

  return {
    agent: context.agent ?? null,
    effort: extractEffort(record) ?? extractEffort(payload) ?? context.currentEffort ?? null,
    tier: eventTier(tier),
    account: eventAccount(record) ?? eventAccount(payload),
    sessionId: context.sessionId,
    rootSessionId: context.rootSessionId,
    timestamp,
    eventKey: buildCodexUsageEventKey(
      // Fork copies rewrite timestamps but keep turn ids; last-only deltas need the timestamp to stay distinct.
      totalUsage && context.currentTurnId ? context.currentTurnId : timestamp,
      totalUsage,
      lastUsage
    ),
    cwd: context.currentCwd ?? context.sessionCwd,
    model: labelCodexModelForTier(resolvedModel, tier),
    hasInferredPricing,
    inputTokens: delta.inputTokens,
    cachedInputTokens: delta.cachedInputTokens,
    cacheWriteTokens: delta.cacheWriteTokens,
    outputTokens: delta.outputTokens,
    reasoningOutputTokens: delta.reasoningOutputTokens,
    totalTokens: delta.totalTokens,
    longContextInputTokens: isLongContext ? delta.inputTokens : 0,
    longContextCachedInputTokens: isLongContext ? delta.cachedInputTokens : 0,
    longContextCacheWriteTokens: isLongContext ? delta.cacheWriteTokens : 0,
    longContextOutputTokens: isLongContext ? delta.outputTokens : 0
  }
}
