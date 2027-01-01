import { useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import type { UsageHistoryProvider } from './usage-history'
import { ClaudeUsagePane } from '@/components/stats/ClaudeUsagePane'
import { CodexUsagePane } from '@/components/stats/CodexUsagePane'
import { GrokUsagePane } from '@/components/stats/GrokUsagePane'
import { UsageDashboard, type View } from './UsageDashboard'
import { useUsageDashboard } from '@/components/stats/use-usage-dashboard'

export function UsageHistoryPane({ provider }: { provider: UsageHistoryProvider }) {
  const now = useNow(60_000)
  const [view, setView] = useState<View>('overview')
  const state = useUsageDashboard(provider)
  return (
    <UsageDashboard
      state={state}
      now={now}
      view={view}
      setView={setView}
      tracking={
        provider === 'claude' ? (
          <ClaudeUsagePane />
        ) : provider === 'codex' ? (
          <CodexUsagePane />
        ) : null
      }
      localLimits={provider === 'grok' ? <GrokUsagePane showCredits={false} /> : undefined}
    />
  )
}
