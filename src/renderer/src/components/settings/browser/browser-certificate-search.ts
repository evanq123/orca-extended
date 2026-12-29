// @protected-copy: certificate exception descriptions
import type { SettingsSearchEntry } from '../search/settings-search'
import type { Translate } from '@/i18n/use-translate'

export function getCertificateSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.browser.certificate.title', 'Certificate exceptions'),
    description: t(
      'settings.browser.certificate.description',
      'Manage certificates trusted in this Orca profile on this device.'
    ),
    keywords: ['HTTPS', 'TLS', 'SSL', 'SHA-256']
  }
}
