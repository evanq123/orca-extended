import { useEffect, useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { CodexUsagePane } from '@/components/stats/CodexUsagePane'
import { CodexDashboard, type View } from './CodexDashboard'
import { useCodexDashboard } from '@/components/stats/use-codex-dashboard'

export function CodexStatsPane() {
  const now = useNow(60_000)
  const [scope, setScope] = useState('local')
  const [view, setView] = useState<View>('overview')
  const state = useCodexDashboard(scope)
  // A host can be retired or revoke access while its summaries are open.
  const unavailable =
    state.data !== null &&
    scope !== 'local' &&
    scope !== 'all' &&
    !state.data.hosts.some((host) => host.id === scope && host.enabled)
  useEffect(() => {
    if (unavailable) {
      setScope('local')
    }
  }, [unavailable])
  return (
    <CodexDashboard
      state={state}
      now={now}
      scope={scope}
      setScope={setScope}
      view={view}
      setView={setView}
      tracking={<CodexUsagePane />}
    />
  )
}
