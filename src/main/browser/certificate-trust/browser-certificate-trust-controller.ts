import { BrowserCertificateChallenges } from './browser-certificate-challenges'
import type {
  BrowserCertificateScope,
  BrowserCertificateException,
  BrowserCertificateProceedResult
} from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  isEligibleLocalCertificateHost,
  toSecureCertificateEndpoint
} from '../../../shared/browser/navigation/browser-url'
import type { PendingCertificateChallenge } from './browser-certificate-challenge'
import {
  inspectCertificate,
  SUPPORTED_CERTIFICATE_ERROR,
  SUPPORTED_CERTIFICATE_ERROR_CODE
} from './browser-certificate-identity'
import { normalizeCertificateError } from '../../../shared/browser/certificate-trust/browser-certificate-errors'
import { BrowserSessionCertificateDecisions } from './browser-session-certificate-decisions'
import { guardCertificateEndpoint } from './browser-certificate-request-guard'
import {
  holdBrowserSessionRequestGate,
  installBrowserSessionRequestGate,
  removeBrowserSessionRequestGate
} from '../sessions/requests/browser-session-request-gate'

export class BrowserCertificateTrustController extends BrowserCertificateChallenges {
  private readonly decisions = new BrowserSessionCertificateDecisions()
  // Sessions whose certificate exceptions Orca answers; others keep Chromium's default denial.
  private readonly sessions = new Set<Electron.Session>()

  private readonly once = new Map<number, PendingCertificateChallenge>()

  configure(directory: string): Promise<void> {
    return this.decisions.configure(directory)
  }

  list(): BrowserCertificateException[] {
    return this.decisions.list()
  }

  async revoke(id: string): Promise<boolean> {
    const affected = await this.decisions.revoke(id, this.sessions)
    if (!affected) {
      return false
    }
    await Promise.all(affected.map((session) => session.closeAllConnections()))
    return true
  }

  private loadOnce(guest: Electron.WebContents, challenge: PendingCertificateChallenge): void {
    const id = guest.id
    const session = guest.session
    let mainRequestId: number | undefined
    const release = guardCertificateEndpoint(
      holdBrowserSessionRequestGate,
      session,
      challenge.secureEndpoint,
      (request) => {
        if (this.once.get(id) !== challenge || request.webContentsId !== id) {
          return false
        }
        if (request.resourceType !== 'mainFrame') {
          return mainRequestId !== undefined
        }
        if (mainRequestId !== undefined) {
          return mainRequestId === request.id
        }
        if (request.url.split('#')[0] !== challenge.navigationUrl.split('#')[0]) {
          return false
        }
        mainRequestId = request.id
        return true
      }
    )
    this.once.set(id, challenge)
    let finished = false
    const finish = (): void => {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      if (this.once.get(id) === challenge) {
        this.once.delete(id)
      }
      void session.closeAllConnections().then(release, () => {
        console.error('[browser] Could not clear one-time connection. Endpoint remains blocked.')
      })
    }
    const timer = setTimeout(finish, 60000)
    timer.unref?.()
    try {
      void guest.loadURL(challenge.navigationUrl).then(finish, finish)
    } catch {
      finish()
    }
  }

  installSessionRequestGuard(session: Electron.Session): void {
    this.sessions.add(session)
    installBrowserSessionRequestGate(session)
  }
  removeSessionRequestGuard(session: Electron.Session): void {
    this.sessions.delete(session)
    this.decisions.forget(session)
    removeBrowserSessionRequestGate(session)
  }

  handleCertificateError(args: {
    event: Pick<Electron.Event, 'preventDefault'>
    webContents: Electron.WebContents
    url: string
    error: string
    certificate: Electron.Certificate
    callback: (isTrusted: boolean) => void
    isMainFrame: boolean
  }): void {
    let answered = false
    const answer = (trusted: boolean): void => {
      if (!answered) {
        answered = true
        args.callback(trusted)
      }
    }
    try {
      const context = this.dependencies.resolveManagedGuestContext(args.webContents.id)
      const parsed = new URL(args.url)
      const endpoint = toSecureCertificateEndpoint(args.url)
      const leaf = inspectCertificate(args.certificate, parsed.hostname, this.now())
      const error = normalizeCertificateError(args.error)
      if (
        !context ||
        !endpoint ||
        !leaf ||
        error !== SUPPORTED_CERTIFICATE_ERROR ||
        parsed.username ||
        parsed.password
      ) {
        answer(false)
        return
      }
      const digest = leaf.digest
      const identity = { secureEndpoint: endpoint, leafCertificateSha256: digest, error }
      const session = args.webContents.session
      const once = this.once.get(args.webContents.id)
      const singleLoad =
        once?.session === session &&
        once.secureEndpoint === endpoint &&
        once.leafCertificateSha256 === digest
      if (this.sessions.has(session) && (singleLoad || this.decisions.trusts(session, identity))) {
        args.event.preventDefault()
        answer(true)
        return
      }
      if (
        args.isMainFrame &&
        parsed.protocol === 'https:' &&
        (context.owner === 'desktop-webview' || isEligibleLocalCertificateHost(parsed.hostname)) &&
        this.sessions.has(session)
      ) {
        this.recordPendingChallenge({
          session,
          validUntil: leaf.validUntil,
          canPersist: this.decisions.canPersist(session),
          webContentsId: args.webContents.id,
          browserPageId: context.browserPageId,
          navigationUrl: args.url,
          origin: parsed.origin,
          displayHost: parsed.host,
          secureEndpoint: endpoint,
          leafCertificateSha256: digest,
          error
        })
      }
      answer(false)
    } catch (error) {
      // Log recording failures so a missing certificate prompt can be diagnosed.
      console.error('[browser-certificate-trust-controller] handleCertificateError failed', error)
      answer(false)
    }
  }

  async proceed(
    browserPageId: string,
    challengeId: string,
    scope?: BrowserCertificateScope
  ): Promise<BrowserCertificateProceedResult> {
    const webContentsId = this.dependencies.resolveWebContentsIdForPage(browserPageId)
    if (webContentsId === null) {
      return { ok: false, reason: 'missing' }
    }
    const pending = this.pendingByGuestId.get(webContentsId)
    if (!pending) {
      return { ok: false, reason: 'missing' }
    }
    if (pending.challengeId !== challengeId || pending.browserPageId !== browserPageId) {
      return { ok: false, reason: 'changed' }
    }
    if (pending.expiresAt <= this.now()) {
      this.clearPending(webContentsId, true)
      return { ok: false, reason: 'expired' }
    }
    if (pending.errorCode !== SUPPORTED_CERTIFICATE_ERROR_CODE) {
      return { ok: false, reason: 'ineligible' }
    }
    if (pending.navigationSequence !== (this.navigationSequenceByGuestId.get(webContentsId) ?? 0)) {
      return { ok: false, reason: 'navigated' }
    }
    const context = this.dependencies.resolveManagedGuestContext(webContentsId)
    const guest = this.dependencies.resolveWebContents(webContentsId)
    if (!context || context.browserPageId !== browserPageId || !guest || guest.isDestroyed()) {
      return { ok: false, reason: 'missing' }
    }
    // Existing RPC clients can only grant their original loopback session exception.
    if (
      !this.sessions.has(guest.session) ||
      guest.session !== pending.session ||
      ((!scope || context.owner !== 'desktop-webview') &&
        !isEligibleLocalCertificateHost(new URL(pending.origin).hostname))
    ) {
      return { ok: false, reason: 'ineligible' }
    }
    if (scope === 'once') {
      if (this.once.has(webContentsId)) {
        return { ok: false, reason: 'changed' }
      }
      this.clearPending(webContentsId, true)
      this.loadOnce(guest, pending)
      return { ok: true }
    }
    const granted = await this.decisions.accept(
      guest.session,
      {
        secureEndpoint: pending.secureEndpoint,
        leafCertificateSha256: pending.leafCertificateSha256,
        error: pending.error
      },
      scope === 'persistent',
      context.sessionProfileId ?? 'default'
    )
    if (!granted) {
      return { ok: false, reason: 'ineligible' }
    }
    // A durable write may outlive the original page. Never navigate a replacement tab.
    if (
      this.pendingByGuestId.get(webContentsId) !== pending ||
      guest.isDestroyed() ||
      this.dependencies.resolveWebContentsIdForPage(browserPageId) !== webContentsId ||
      pending.expiresAt <= this.now() ||
      !this.sessions.has(pending.session)
    ) {
      return { ok: false, reason: 'changed' }
    }
    const navigationUrl = pending.navigationUrl
    this.clearPending(webContentsId, true)
    void guest.loadURL(navigationUrl).catch(() => {})
    return { ok: true }
  }
}
