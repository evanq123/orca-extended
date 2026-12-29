// @protected-copy: certificate exception management.
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserCertificateException } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

export function BrowserCertificateExceptions({
  entry
}: {
  entry: SettingsSearchEntry
}): React.JSX.Element {
  const profiles = useAppStoreKey('browserSessionProfiles')
  const t = useTranslate()
  const [rows, setRows] = useState<BrowserCertificateException[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    const refresh = (): void => {
      void window.api.browser.listCertificateExceptions().then(
        (list) => {
          if (active) {
            setRows(list)
          }
        },
        () => {
          if (active) {
            setFailed(true)
          }
        }
      )
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [])
  const revoke = async (id: string): Promise<void> => {
    setBusy(true)
    try {
      setFailed(!(await window.api.browser.revokeCertificateException(id)))
      setRows(await window.api.browser.listCertificateExceptions())
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }
  return (
    <SearchableSetting
      id="browser-certificate-exceptions"
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
    >
      <div className="space-y-2 text-sm">
        <div className="font-medium">{entry.title}</div>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
        {failed ? (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'settings.browser.certificate.failed',
              'Could not update certificate exceptions. Reopen Settings and try again.'
            )}
          </p>
        ) : null}
        {rows?.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('settings.browser.certificate.empty', 'No certificate exceptions.')}
          </p>
        ) : null}
        {rows?.length ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.browser.certificate.revokeWarning',
              'Revoking trust closes network connections in the affected browser profile. Reload open pages to check their certificates again.'
            )}
          </p>
        ) : null}
        {rows?.map((row) => (
          <div key={row.id} className="flex items-center justify-between gap-3 border-t pt-2">
            <div className="min-w-0 space-y-1">
              <div className="break-all select-text">{row.secureEndpoint}</div>
              <div className="text-xs text-muted-foreground">
                {translateBrowserSessionProfileLabel(
                  profiles.find((p) => p.id === row.profile)?.label,
                  row.profile,
                  t
                )}{' '}
                ·{' '}
                {row.scope === 'session'
                  ? t('settings.browser.certificate.session', 'This session')
                  : t('settings.browser.certificate.saved', 'Saved on this device')}
              </div>
              <div className="font-mono text-xs break-all select-text text-muted-foreground">
                {t('settings.browser.certificate.digest', 'SHA-256')}{' '}
                {row.leafCertificateSha256.toUpperCase().match(/../g)?.join(':')}
              </div>
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void revoke(row.id)}>
              {t('settings.browser.certificate.revoke', 'Revoke')}
            </Button>
          </div>
        ))}
      </div>
    </SearchableSetting>
  )
}
