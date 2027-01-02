import { ipcMain } from 'electron'
import { isFullTrustUIRendererMainFrame } from './ui'
import { budgetSnapshots, observeBudgets } from '../agent-usage/plugin-budgets'
import { notifyBudgetChanged } from './provider-budget-events'
import { RATE_LIMIT_IPC_CHANNELS } from '#shared/backend/backend-limits-ipc-channels'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../codex-accounts/service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export function registerLazyRateLimitHandlers(
  rateLimits: RateLimitService,
  codexAccounts: CodexAccountService,
  getSettings: () => GlobalSettings
): void {
  registerLazyIpcHandleGroup(RATE_LIMIT_IPC_CHANNELS, async (ipc) => {
    const { registerRateLimitHandlers } = await import('./rate-limits')
    registerRateLimitHandlers(rateLimits, codexAccounts, getSettings, ipc)
  })
}

export function registerProviderBudgetHandlers(): void {
  observeBudgets(notifyBudgetChanged)
  ipcMain.handle('rateLimits:providerBudgets', (event) =>
    isFullTrustUIRendererMainFrame(event) ? budgetSnapshots() : []
  )
}
