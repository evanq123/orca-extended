import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import type { TurnInference } from '#shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isAgentSessionContextClear } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'

export function latestInference(rows: readonly AgentJournalRenderItem[]) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const body = rows[i].body
    if (isAgentSessionContextClear(body)) {
      return undefined
    }
    const turn = readAgentJournalTurn(body)
    if (turn && turn.state !== 'running') {
      return turn.inference
    }
  }
  return undefined
}

const INLINE_TEXT = 'whitespace-nowrap [text-box:trim-both_cap_alphabetic]'

export function NativeChatInference({
  metrics,
  inline = false,
  className
}: {
  metrics: TurnInference
  inline?: boolean
  className?: string
}) {
  const locale = useIntlLocale()
  const formatRate = (value: number) =>
    value.toLocaleString(locale, { maximumFractionDigits: value >= 100 ? 0 : 1 })

  const t = useTranslate()

  const { input, output, prefill, decode, estimated } = metrics
  const prefix = estimated ? '≈' : ''
  const unit = inline ? 't/s' : 'tok/s'
  const itemClass = inline ? INLINE_TEXT : 'whitespace-nowrap'
  const inputLabel = inline ? formatContextTokenCount(input) : input.toLocaleString(locale)
  const outputLabel = inline ? formatContextTokenCount(output) : output.toLocaleString(locale)
  return (
    <div
      className={
        inline
          ? `flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-chat-foreground-faint tabular-nums${className ? ` ${className}` : ''}`
          : `flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-2 pt-1 text-xs text-chat-foreground-faint tabular-nums${className ? ` ${className}` : ''}`
      }
      aria-label={t('fork.NativeChatInference.lastTurnUsage', 'Last turn token usage')}
    >
      {!inline && <span>{t('fork.NativeChatInference.lastTurn', 'Last turn')}</span>}
      <span
        className={itemClass}
        title={t(
          'fork.NativeChatInference.inputTokens',
          'Last turn input: {{value0}} tokens (including cached)',
          { value0: input.toLocaleString(locale) }
        )}
      >
        {t('fork.NativeChatInference.inputLabel', 'In')} {inputLabel}
      </span>
      <span
        className={itemClass}
        title={t('fork.NativeChatInference.outputTokens', 'Last turn output: {{value0}} tokens', {
          value0: output.toLocaleString(locale)
        })}
      >
        {t('fork.NativeChatInference.outputLabel', 'Out')} {outputLabel}
      </span>
      {prefill !== undefined && (
        <span
          className={itemClass}
          title={
            estimated
              ? t(
                  'fork.NativeChatInference.estimatedPrefill',
                  'Uncached input divided by time to first streamed text, including queue and network time'
                )
              : t('fork.NativeChatInference.reportedPrefill', 'Reported prompt processing speed')
          }
        >
          {t('fork.NativeChatInference.prefill', 'Prefill')} {prefix}
          {formatRate(prefill)} {unit}
        </span>
      )}
      {decode !== undefined && (
        <span
          className={itemClass}
          title={
            estimated
              ? t(
                  'fork.NativeChatInference.estimatedDecode',
                  'Estimated from the first to last streamed text, including buffering'
                )
              : t('fork.NativeChatInference.reportedDecode', 'Reported generation speed')
          }
        >
          {t('fork.NativeChatInference.decode', 'Decode')} {prefix}
          {formatRate(decode)} {unit}
        </span>
      )}
    </div>
  )
}
