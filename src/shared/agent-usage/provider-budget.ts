import type { PluginBudget } from '../plugins/workers/plugin-host-api-usage'
export type BudgetView = PluginBudget & { pluginId: string }
export type BudgetReport = NonNullable<BudgetView['report']>
export type BudgetBridge = {
  getProviderBudgets?: () => Promise<BudgetView[]>
  onProviderBudgetsChanged?: (listener: () => void) => () => void
}
