import { randomUUID } from 'node:crypto'
import type { BrowserCertificateFailure } from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  certificateChallengeIdentityMatches,
  CERTIFICATE_CHALLENGE_TTL_MS,
  MAX_PENDING_CERTIFICATE_CHALLENGES,
  toBrowserCertificateFailure,
  type BrowserCertificateTrustControllerDependencies,
  type PendingCertificateChallenge
} from './browser-certificate-challenge'
import { getSupportedCertificateErrorCode } from './browser-certificate-identity'

export class BrowserCertificateChallenges {
  protected readonly pendingByGuestId = new Map<number, PendingCertificateChallenge>()
  protected readonly navigationSequenceByGuestId = new Map<number, number>()
  private readonly expiryTimerByGuestId = new Map<number, ReturnType<typeof setTimeout>>()
  constructor(protected readonly dependencies: BrowserCertificateTrustControllerDependencies) {}

  onGuestRegistered(webContentsId: number, browserPageId: string): void {
    const pending = this.pendingByGuestId.get(webContentsId)
    if (!pending) {
      return
    }
    pending.browserPageId = browserPageId
    this.emitFailure(pending)
  }

  onGuestRetired(webContentsId: number): void {
    try {
      this.clearPending(webContentsId, true)
    } finally {
      this.navigationSequenceByGuestId.delete(webContentsId)
    }
  }

  onMainFrameNavigationStarted(webContentsId: number): void {
    this.navigationSequenceByGuestId.set(
      webContentsId,
      (this.navigationSequenceByGuestId.get(webContentsId) ?? 0) + 1
    )
    this.clearPending(webContentsId, true)
  }

  hasFailureForGuest(webContentsId: number): boolean {
    const pending = this.pendingByGuestId.get(webContentsId)
    if (!pending) {
      return false
    }
    if (pending.expiresAt <= this.now()) {
      this.clearPending(webContentsId, true)
      return false
    }
    return true
  }

  getFailure(browserPageId: string): BrowserCertificateFailure | null {
    this.pruneExpired()
    for (const pending of this.pendingByGuestId.values()) {
      if (pending.browserPageId === browserPageId) {
        return toBrowserCertificateFailure(pending)
      }
    }
    return null
  }

  protected recordPendingChallenge(args: {
    session: Electron.Session
    validUntil: number
    canPersist: boolean
    webContentsId: number
    browserPageId: string | null
    navigationUrl: string
    origin: string
    displayHost: string
    secureEndpoint: string
    leafCertificateSha256: string
    error: string
  }): void {
    const navigationSequence = this.navigationSequenceByGuestId.get(args.webContentsId) ?? 0
    const existing = this.pendingByGuestId.get(args.webContentsId)
    if (
      existing &&
      certificateChallengeIdentityMatches(existing, {
        navigationSequence,
        secureEndpoint: args.secureEndpoint,
        leafCertificateSha256: args.leafCertificateSha256,
        error: args.error
      })
    ) {
      return
    }
    this.clearPending(args.webContentsId, true)
    const observedAt = this.now()
    const pending: PendingCertificateChallenge = {
      challengeId: this.dependencies.createChallengeId?.() ?? randomUUID(),
      session: args.session,
      canPersist: args.canPersist,
      guestWebContentsId: args.webContentsId,
      browserPageId: args.browserPageId,
      navigationSequence,
      navigationUrl: args.navigationUrl,
      origin: args.origin,
      displayHost: args.displayHost,
      secureEndpoint: args.secureEndpoint,
      leafCertificateSha256: args.leafCertificateSha256,
      errorCode: getSupportedCertificateErrorCode(args.error),
      error: args.error,
      observedAt,
      expiresAt: Math.min(args.validUntil, observedAt + CERTIFICATE_CHALLENGE_TTL_MS)
    }
    this.pendingByGuestId.set(args.webContentsId, pending)
    this.scheduleExpiry(pending)
    this.enforcePendingBound()
    this.emitFailure(pending)
  }

  private emitFailure(pending: PendingCertificateChallenge): void {
    if (pending.browserPageId) {
      this.dependencies.onFailureChanged(
        pending.guestWebContentsId,
        toBrowserCertificateFailure(pending),
        pending.navigationUrl
      )
    }
  }

  protected clearPending(webContentsId: number, notify: boolean): void {
    const pending = this.pendingByGuestId.get(webContentsId)
    this.pendingByGuestId.delete(webContentsId)
    const timer = this.expiryTimerByGuestId.get(webContentsId)
    if (timer) {
      clearTimeout(timer)
      this.expiryTimerByGuestId.delete(webContentsId)
    }
    if (notify && pending?.browserPageId) {
      this.dependencies.onFailureChanged(webContentsId, null)
    }
  }

  private scheduleExpiry(pending: PendingCertificateChallenge): void {
    const timer = setTimeout(
      () => {
        if (
          this.pendingByGuestId.get(pending.guestWebContentsId)?.challengeId === pending.challengeId
        ) {
          this.clearPending(pending.guestWebContentsId, true)
        }
      },
      Math.max(0, pending.expiresAt - this.now())
    )
    timer.unref?.()
    this.expiryTimerByGuestId.set(pending.guestWebContentsId, timer)
  }

  private pruneExpired(): void {
    const now = this.now()
    for (const pending of this.pendingByGuestId.values()) {
      if (pending.expiresAt <= now) {
        this.clearPending(pending.guestWebContentsId, true)
      }
    }
  }

  private enforcePendingBound(): void {
    while (this.pendingByGuestId.size > MAX_PENDING_CERTIFICATE_CHALLENGES) {
      const oldest = this.pendingByGuestId.keys().next().value as number | undefined
      if (oldest === undefined) {
        return
      }
      this.clearPending(oldest, true)
    }
  }

  protected now(): number {
    return this.dependencies.now?.() ?? Date.now()
  }
}
