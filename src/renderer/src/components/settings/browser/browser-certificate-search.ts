// @protected-copy: certificate exception descriptions
import { searchKeywords } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'
import type { Translate } from '@/i18n/use-translate'

export function getCertificateSearchEntry(t: Translate): SettingsSearchEntry {
  return {
    title: t('settings.browser.certificate.title', 'Certificate exceptions'),
    description: t(
      'settings.browser.certificate.description',
      'Manage certificates trusted in this Orca profile on this device.'
    ),
    keywords: searchKeywords(
      [
        ['settings.browser.certificate.https', 'HTTPS'],
        ['settings.browser.certificate.tls', 'TLS'],
        ['settings.browser.certificate.ssl', 'SSL'],
        ['settings.browser.certificate.digest', 'SHA-256']
      ],
      t
    )
  }
}
