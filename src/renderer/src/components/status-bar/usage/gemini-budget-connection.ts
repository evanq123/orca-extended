import { CircleCheck, CirclePause, Clock3, Loader2, TriangleAlert } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
export const getConnectionStatus = createLocalizedCatalog(() => ({
  ready: { label: translate('fork.GeminiBudgetStatus.connected', 'Connected'), icon: CircleCheck },
  connecting: {
    label: translate('fork.GeminiBudgetStatus.connecting', 'Connecting…'),
    icon: Loader2
  },
  waiting: {
    label: translate('fork.GeminiBudgetStatus.connected', 'Connected'),
    icon: CircleCheck
  },
  stale: { label: translate('fork.GeminiBudgetStatus.stale', 'Stale'), icon: Clock3 },
  error: {
    label: translate('fork.GeminiBudgetStatus.checkConnection', 'Check connection'),
    icon: TriangleAlert
  },
  off: { label: translate('fork.GeminiBudgetStatus.paused', 'Paused'), icon: CirclePause }
}))
