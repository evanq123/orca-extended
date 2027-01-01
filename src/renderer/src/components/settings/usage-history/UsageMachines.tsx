import {
  SettingsRow,
  SettingsSwitchRow
} from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { DashboardSelect, displayValue } from './DashboardControls'
import { providerNames, type DashboardData } from './usage-history'
import type { useUsageDashboard } from '@/components/stats/use-usage-dashboard'

type Host = DashboardData['hosts'][number]
type Actions = Pick<
  ReturnType<typeof useUsageDashboard>,
  'provider' | 'setEnabled' | 'loading' | 'link' | 'clear'
>
export function sourceStatus(t: Translate, locale: string, host: Host): string {
  const statuses = {
    live: t('fork.stats.dashboard.live', 'Live'),
    cached: t('fork.stats.dashboard.cachedHost', 'Offline · cached'),
    offline: t('fork.stats.dashboard.offline', 'Offline'),
    unsupported: t('fork.stats.dashboard.unsupported', 'Update Orca on this machine'),
    disabled: t(
      'fork.stats.dashboard.disabled',
      'Sync off · requires usage tracking on this machine'
    ),
    error: t('fork.stats.dashboard.error', 'Refresh failed')
  }
  return [
    statuses[host.status],
    host.syncedAt &&
      new Date(host.syncedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  ]
    .filter(Boolean)
    .join(' · ')
}

export function UsageMachines({ data, actions }: { data: DashboardData; actions: Actions }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const name = providerNames[actions.provider]
  const local = data.hosts.find((host) => host.id === 'local')
  const accounts = local?.accounts.filter((account) => account !== 'unknown') ?? []
  const accountName = (value: string) => displayValue(t, data.hosts, 'account', value)
  const clear = t('fork.stats.dashboard.clear', 'Clear history')
  const remote = data.hosts.filter((host) => host.id !== 'local')
  return (
    <>
      <SettingsGroup
        title={
          <>
            {name} · {t('fork.stats.dashboard.machines', 'Machines')}
          </>
        }
        description={t(
          'fork.stats.dashboard.sync',
          'Enable a machine to cache its {{name}} usage summaries and reset readings here for up to 12 months. Turning sync off removes that machine’s cached {{name}} usage and account links.',
          { name }
        )}
      >
        {local && (
          <SettingsRow
            label={local.name}
            description={sourceStatus(t, locale, local)}
            control={null}
          />
        )}
        {remote.map((host) => (
          <SettingsSwitchRow
            key={host.id}
            label={<span className="wrap-anywhere">{host.name}</span>}
            ariaLabel={t('fork.stats.dashboard.syncHost', 'Sync usage from {{name}}', {
              name: host.name
            })}
            description={sourceStatus(t, locale, host)}
            disabled={actions.loading}
            checked={host.enabled}
            onChange={(enabled) => actions.setEnabled(host.id, enabled)}
          />
        ))}
        {!remote.length && (
          <p data-settings-row="" className="py-3 text-xs text-muted-foreground">
            {t(
              'fork.stats.dashboard.noMachines',
              'Connect a remote Orca host to include other machines.'
            )}
          </p>
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t('fork.stats.dashboard.links', 'Account links')}
        description={t(
          'fork.stats.dashboard.linkHelp',
          'Link matching accounts for the combined view. Only the last eight characters of each account fingerprint appear here. Unknown accounts cannot be linked.'
        )}
      >
        {local && (
          <SettingsRow
            label={local.name}
            description={
              accounts.map(accountName).join(' · ') ||
              t('fork.stats.dashboard.noAccounts', 'No identified local accounts yet.')
            }
            control={null}
          />
        )}
        {remote
          .filter((host) => host.enabled)
          .map((host) =>
            host.accounts
              .filter((account) => account !== 'unknown')
              .map((account) => {
                const linked = data.links[JSON.stringify([host.id, account])]
                const label = `${host.name} · ${accountName(account)}`
                return (
                  <SettingsRow
                    key={JSON.stringify([host.id, account])}
                    label={<span className="wrap-anywhere">{label}</span>}
                    control={
                      <DashboardSelect
                        label={t('fork.stats.dashboard.link', 'Link {{label}} to local account', {
                          label
                        })}
                        value={linked ?? 'none'}
                        options={[
                          { value: 'none', label: t('fork.stats.dashboard.unlinked', 'Unlinked') },
                          ...Array.from(new Set(linked ? [...accounts, linked] : accounts)).map(
                            (value) => ({ value, label: accountName(value) })
                          )
                        ]}
                        disabled={actions.loading || (!accounts.length && !linked)}
                        onChange={(value) =>
                          actions.link(host.id, account, value === 'none' ? null : value)
                        }
                      />
                    }
                  />
                )
              })
          )}
      </SettingsGroup>
      <SettingsGroup title={t('fork.stats.dashboard.storage', 'History on this computer')}>
        <SettingsRow
          label={t('fork.stats.dashboard.retention', '12 months of history')}
          description={t(
            'fork.stats.dashboard.storageHelp',
            'Includes detailed local records, daily totals and reset readings.'
          )}
          control={
            <Dialog>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline" disabled={actions.loading}>
                  {clear}
                </Button>
              </DialogTrigger>
              <DialogContent size="confirm" initialFocus="cancel">
                <DialogHeader>
                  <DialogTitle>
                    {t('fork.stats.dashboard.clearTitle', 'Clear {{name}} dashboard history?', {
                      name
                    })}
                  </DialogTitle>
                  <DialogDescription>
                    {t(
                      'fork.stats.dashboard.clearHelp',
                      'This deletes {{name}} history, account links and cached summaries on this computer and turns off {{name}} sync. Original files, usage tracking settings and other providers stay unchanged. This cannot be undone.',
                      { name }
                    )}
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogCancel variant="ghost" />
                  <DialogClose asChild>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={actions.clear}
                      disabled={actions.loading}
                    >
                      {clear}
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          }
        />
      </SettingsGroup>
    </>
  )
}
