import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'

import { normalizeCertificateError } from '../../../shared/browser/certificate-trust/browser-certificate-errors'

export const SUPPORTED_CERTIFICATE_ERROR = 'ERR_CERT_AUTHORITY_INVALID'
export const SUPPORTED_CERTIFICATE_ERROR_CODE = -202

export function getSupportedCertificateErrorCode(error: string): number | null {
  return normalizeCertificateError(error) === SUPPORTED_CERTIFICATE_ERROR
    ? SUPPORTED_CERTIFICATE_ERROR_CODE
    : null
}

// Chromium may report the authority error even if the leaf has another defect.
export function inspectCertificate(
  certificate: Electron.Certificate,
  hostname: string,
  now: number
): { digest: string; validUntil: number } | null {
  try {
    const leaf = new X509Certificate(certificate.data)
    const host = hostname.replace(/^\[|\]$/g, '')
    const matches = isIP(host) ? leaf.checkIP(host) : leaf.checkHost(host, { subject: 'never' })
    const validUntil = Date.parse(leaf.validTo)
    if (!matches || !(Date.parse(leaf.validFrom) <= now && now < validUntil)) {
      return null
    }
    return { digest: leaf.fingerprint256.replaceAll(':', '').toLowerCase(), validUntil }
  } catch {
    return null
  }
}
