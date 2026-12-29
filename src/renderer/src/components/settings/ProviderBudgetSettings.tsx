import { ProviderBudgetStatus, useProviderBudgets } from '../status-bar/usage/GeminiBudgetStatus'
export function ProviderBudgetSettings() {
  const reports = useProviderBudgets(true)
  return reports.map((view) => <ProviderBudgetStatus key={view.provider} view={view} />)
}
