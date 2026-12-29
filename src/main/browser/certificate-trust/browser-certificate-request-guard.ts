import type { Session } from 'electron'
import { toSecureCertificateEndpoint } from '../../../shared/browser/navigation/browser-url'

export function allowsCertificateRequest(
  session: Session,
  details: Electron.OnBeforeRequestListenerDetails
): boolean {
  const guards = temporaryGuards.get(session)
  const guard = guards?.get(toSecureCertificateEndpoint(details.url) ?? '')
  return !guard || guard(details)
}

// A TLS connection can be reused without another certificate-error event.
// Fence the endpoint while one page loads and until that pool has drained.
const temporaryGuards = new WeakMap<
  Session,
  Map<string, (details: Electron.OnBeforeRequestListenerDetails) => boolean>
>()

export function guardCertificateEndpoint(
  holdBrowserSessionRequestGate: (session: Session) => () => void,
  session: Session,
  endpoint: string,
  allowed: (details: Electron.OnBeforeRequestListenerDetails) => boolean
): () => void {
  const guards = temporaryGuards.get(session) ?? new Map()
  if (guards.has(endpoint)) {
    throw new Error('Certificate decision in progress')
  }
  const release = holdBrowserSessionRequestGate(session)
  guards.set(endpoint, allowed)
  temporaryGuards.set(session, guards)
  return () => {
    guards.delete(endpoint)
    if (!guards.size) {
      temporaryGuards.delete(session)
    }
    release()
  }
}
