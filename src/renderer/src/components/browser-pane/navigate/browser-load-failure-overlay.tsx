import { SecuritySurface } from '@/components/ui/security-surface'
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  BrowserCertificateFailure,
  BrowserCertificateScope,
  BrowserCertificateProceedFailureReason,
  BrowserCertificateProceedResult,
  BrowserLoadError
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCertificatePresentationLoadError,
  browserCertificateProceedFailureKind,
  matchBrowserCertificateFailure
} from '../../../../../shared/browser/certificate-trust/browser-certificate-failure-match'
import {
  describeBrowserLoadFailure,
  type BrowserLoadFailureRoute
} from '../../../../../shared/browser/navigation/browser-load-failure'
import {
  formatLoadFailureDescription,
  formatLoadFailureTitle,
  isCertificateLoadError
} from './browser-notices'
import {
  BrowserLoadFailureAutoRetryStatus,
  type BrowserLoadFailureAutoRetry,
  type BrowserLoadFailureRetry
} from './browser-load-failure-auto-retry'

type BrowserLoadFailureOverlayProps = {
  loadError: BrowserLoadError
  externalUrl?: string | null
  onRetry: BrowserLoadFailureRetry
  onOpenExternal?: (url: string) => void
  certificateFailure?: BrowserCertificateFailure | null
  expectedBrowserPageId?: string | null
  allowCertificateScopes?: boolean
  onProceedCertificate?: (
    challengeId: string,
    scope?: BrowserCertificateScope
  ) => Promise<BrowserCertificateProceedResult>
  /** Set for SSH-routed pages: connection failures usually mean the SSH host cannot reach the site. */
  sshRoutedHint?: boolean
  /** Set when the page's SSH host carries a persisted "Try anyway": undoes it so the connection check runs again. */
  onRecheckSshRoute?: (() => void) | null
  /** How the page reaches the network; omit when this pane can't tell. */
  route?: BrowserLoadFailureRoute | null
  /** Set by panes whose Retry goes out the page's own route, so the page can recover by itself. */
  autoRetry?: BrowserLoadFailureAutoRetry
}

type CertificateProceedAttempt = {
  challengeId: string
  state: 'submitting' | 'failed'
  showConnecting: boolean
  reason?: BrowserCertificateProceedFailureReason | 'request-failed'
}

function formatCertificateProceedFailure(
  reason: BrowserCertificateProceedFailureReason | 'request-failed',
  t: Translate = translate
): string {
  const kind = browserCertificateProceedFailureKind(reason)
  if (kind === 'expired') {
    return t(
      'browser.loadFailure.certificateChallengeExpired',
      'This certificate approval expired. Retry the page to request a new one.'
    )
  }
  if (kind === 'changed') {
    return t(
      'browser.loadFailure.certificateChallengeChanged',
      'The certificate request changed. Retry the page and review the new warning.'
    )
  }
  if (kind === 'request-failed') {
    return t(
      'browser.loadFailure.certificateProceedFailed',
      'Orca could not approve this certificate request. Retry the page and try again.'
    )
  }
  return t(
    'browser.loadFailure.certificateChallengeUnavailable',
    'This certificate request is no longer available. Retry the page to request a new one.'
  )
}

export function BrowserLoadFailureOverlay({
  loadError,
  externalUrl,
  onRetry,
  onOpenExternal,
  certificateFailure,
  expectedBrowserPageId,
  allowCertificateScopes,
  onProceedCertificate,
  sshRoutedHint,
  onRecheckSshRoute,
  route = null,
  autoRetry
}: BrowserLoadFailureOverlayProps): React.JSX.Element {
  const t = useTranslate()
  const connectingTimerRef = useRef<{
    challengeId: string
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const [proceedAttempt, setProceedAttempt] = useState<CertificateProceedAttempt | null>(null)
  const matchingCertificateFailure = matchBrowserCertificateFailure({
    loadError,
    certificateFailure,
    expectedBrowserPageId,
    canProceed: Boolean(onProceedCertificate)
  })
  const presentationLoadError = browserCertificatePresentationLoadError(
    loadError,
    matchingCertificateFailure
  )
  const certificateError = isCertificateLoadError(presentationLoadError)
  const failure = describeBrowserLoadFailure(presentationLoadError, route)
  const description = formatLoadFailureDescription(presentationLoadError, failure, sshRoutedHint, t)
  const activeProceedAttempt =
    proceedAttempt?.challengeId === matchingCertificateFailure?.challengeId ? proceedAttempt : null
  const actionsDisabled = activeProceedAttempt?.state === 'submitting'

  useEffect(() => {
    return () => {
      if (connectingTimerRef.current) {
        clearTimeout(connectingTimerRef.current.timer)
        connectingTimerRef.current = null
      }
    }
  }, [matchingCertificateFailure?.challengeId])

  const proceedCertificate = (scope?: BrowserCertificateScope): void => {
    if (!matchingCertificateFailure || !onProceedCertificate || actionsDisabled) {
      return
    }
    const challengeId = matchingCertificateFailure.challengeId
    setProceedAttempt({ challengeId, state: 'submitting', showConnecting: false })
    connectingTimerRef.current = {
      challengeId,
      timer: setTimeout(() => {
        setProceedAttempt((current) =>
          current?.challengeId === challengeId && current.state === 'submitting'
            ? { ...current, showConnecting: true }
            : current
        )
      }, 200)
    }
    void onProceedCertificate(challengeId, scope)
      .then((result) => {
        if (connectingTimerRef.current?.challengeId === challengeId) {
          clearTimeout(connectingTimerRef.current.timer)
          connectingTimerRef.current = null
        }
        if (!result.ok) {
          setProceedAttempt((current) =>
            current?.challengeId === challengeId
              ? {
                  challengeId,
                  state: 'failed',
                  showConnecting: false,
                  reason: result.reason
                }
              : current
          )
        }
      })
      .catch(() => {
        if (connectingTimerRef.current?.challengeId === challengeId) {
          clearTimeout(connectingTimerRef.current.timer)
          connectingTimerRef.current = null
        }
        setProceedAttempt((current) =>
          current?.challengeId === challengeId
            ? {
                challengeId,
                state: 'failed',
                showConnecting: false,
                reason: 'request-failed'
              }
            : current
        )
      })
  }
  const retryButton = (
    <Button
      size="sm"
      variant={certificateError && externalUrl ? 'outline' : 'default'}
      disabled={actionsDisabled}
      onClick={() => void onRetry()}
    >
      {t('browser.loadFailure.retry', 'Retry')}
    </Button>
  )
  const certificateActions = (
    <>
      {externalUrl && onOpenExternal ? (
        <Button size="sm" disabled={actionsDisabled} onClick={() => onOpenExternal(externalUrl)}>
          {t('browser.loadFailure.openExternally', 'Open Externally')}
        </Button>
      ) : null}
      {retryButton}
      {matchingCertificateFailure ? (
        <CertificateApproval
          key={matchingCertificateFailure.challengeId}
          failure={matchingCertificateFailure}
          allowCertificateScopes={allowCertificateScopes}
          actionsDisabled={actionsDisabled}
          proceedCertificate={proceedCertificate}
          connecting={actionsDisabled && activeProceedAttempt.showConnecting}
        />
      ) : null}
    </>
  )
  return (
    <SecuritySurface>
      <div className="scrollbar-sleek absolute inset-0 z-20 overflow-y-auto bg-background">
        <div className="flex min-h-full items-center justify-center px-8 pt-12 pb-24">
          <div aria-live="polite" className="w-full max-w-lg">
            <h2 className="text-xl font-semibold text-balance text-foreground">
              {formatLoadFailureTitle(presentationLoadError, failure, t)}
            </h2>
            {description ? (
              <p className="mt-2 text-sm text-pretty text-muted-foreground">{description}</p>
            ) : null}
            {failure.errorName ? (
              <p className="mt-3 font-mono text-xs text-muted-foreground">{failure.errorName}</p>
            ) : null}
            {activeProceedAttempt?.state === 'failed' && activeProceedAttempt.reason ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {formatCertificateProceedFailure(activeProceedAttempt.reason, t)}
              </p>
            ) : null}
            <div className="mt-6 flex flex-wrap items-center gap-2">
              {certificateError ? (
                certificateActions
              ) : (
                <>
                  {retryButton}
                  {onRecheckSshRoute ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="browser-load-failure-recheck-ssh-route"
                      onClick={onRecheckSshRoute}
                    >
                      {t('browser.loadFailure.recheckSshRoute', 'Run connection check')}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
            <BrowserLoadFailureAutoRetryStatus
              failureKey={`${presentationLoadError.validatedUrl}\n${failure.kind}`}
              failure={failure}
              autoRetry={autoRetry}
              retry={onRetry}
            />
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}

function CertificateApproval({
  failure,
  allowCertificateScopes,
  actionsDisabled,
  proceedCertificate,
  connecting
}: {
  failure: BrowserCertificateFailure
  allowCertificateScopes?: boolean
  actionsDisabled: boolean
  proceedCertificate: (scope?: BrowserCertificateScope) => void
  connecting: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <details className="basis-full mt-2 text-sm">
      <summary className="cursor-pointer text-destructive">
        {t('browser.loadFailure.proceedUnsafe', 'Proceed Anyway (Unsafe)')}
      </summary>
      <p className="my-2">
        {t(
          'browser.certificate.verify',
          'Verify this SHA-256 fingerprint with the site administrator before continuing. A false certificate could expose your passwords.'
        )}
      </p>
      <p className="font-mono text-xs break-all select-text">{failure.origin}</p>
      <p className="my-2 font-mono text-xs break-all select-text">
        {failure.leafCertificateSha256?.toUpperCase().match(/../g)?.join(':')}
      </p>
      {allowCertificateScopes && failure.leafCertificateSha256 ? (
        <>
          <p className="my-2 text-xs text-muted-foreground">
            {t(
              'browser.certificate.scope',
              'Once allows this page load only. Longer approvals apply to every tab in this browser profile on this device. Remove them in Settings → Browser.'
            )}
          </p>
          <p className="my-2 text-xs text-muted-foreground">
            {t(
              'browser.certificate.connections',
              'Finishing a one-time load or revoking trust may interrupt other connections in this profile.'
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled}
              onClick={() => proceedCertificate('once')}
            >
              {t('browser.certificate.once', 'Proceed once')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={actionsDisabled}
              onClick={() => proceedCertificate('session')}
            >
              {t('browser.certificate.session', 'Trust for this session')}
            </Button>
            {failure.canPersist ? (
              <Button
                size="sm"
                variant="outline"
                disabled={actionsDisabled}
                onClick={() => proceedCertificate('persistent')}
              >
                {t('browser.certificate.save', 'Always trust this certificate')}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={actionsDisabled}
          onClick={() => proceedCertificate()}
        >
          {t('browser.certificate.session', 'Trust for this session')}
        </Button>
      )}
      {connecting ? (
        <span className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" />
          {t('browser.loadFailure.connecting', 'Connecting…')}
        </span>
      ) : null}
    </details>
  )
}
