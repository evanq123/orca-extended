import { expect, it, vi } from 'vitest'
import { createSelfSignedCertForHost } from '../../network/node-env-proxy-fetch.test-fixture'
import { BrowserCertificateTrustController } from './browser-certificate-trust-controller'
import { allowsCertificateRequest } from './browser-certificate-request-guard'

const url = 'https://service.example.test:8443/start'
const cert = createSelfSignedCertForHost('service.example.test').cert
const now = Date.UTC(2026, 0, 1)
function fixture() {
  const closeAllConnections = vi.fn(async () => {})
  const load = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isolated Electron session with only the request gate API.
  const session = {
    storagePath: null,
    closeAllConnections,
    webRequest: { onBeforeRequest: vi.fn() }
  } as unknown as Electron.Session
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no actual web contents or navigation.
  const guest = {
    id: 3,
    session,
    isDestroyed: () => false,
    loadURL: () => load.promise
  } as unknown as Electron.WebContents
  const clock = { time: now }
  const controller = new BrowserCertificateTrustController({
    resolveManagedGuestContext: () => ({
      browserPageId: 'tab',
      owner: 'desktop-webview',
      sessionProfileId: null,
      worktreeId: null
    }),
    resolveWebContentsIdForPage: () => guest.id,
    resolveWebContents: () => guest,
    onFailureChanged: vi.fn(),
    now: () => clock.time
  })
  controller.installSessionRequestGuard(session)
  const check = (
    data = cert,
    address = url,
    error = 'net::ERR_CERT_AUTHORITY_INVALID',
    isMainFrame = true
  ) => {
    const callback = vi.fn()
    controller.handleCertificateError({
      event: { preventDefault: vi.fn() },
      webContents: guest,
      url: address,
      error,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the decision reads the PEM rather than renderer metadata.
      certificate: { data } as Electron.Certificate,
      callback,
      isMainFrame
    })
    expect(callback).toHaveBeenCalledTimes(1)
    return callback.mock.calls[0][0]
  }
  const request = (id: number, webContentsId: number) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercise only the fields the guard checks.
    return allowsCertificateRequest(session, {
      url,
      resourceType: 'mainFrame',
      webContentsId,
      id
    } as Electron.OnBeforeRequestListenerDetails)
  }
  return { controller, session, clock, load, check, request, closeAllConnections }
}

it('never offers a grant for invalid names, dates, error classes, malformed certificates or subresources', () => {
  const { controller, clock, check } = fixture()
  expect(check(cert, 'https://wrong.example.test')).toBe(false)
  expect(check('invalid')).toBe(false)
  expect(check(cert, url, 'net::ERR_CERT_REVOKED')).toBe(false)
  expect(check(cert, url, undefined, false)).toBe(false)
  clock.time = Date.UTC(2050, 0, 1)
  expect(check()).toBe(false)
  clock.time = Date.UTC(2019, 0, 1)
  expect(check()).toBe(false)
  expect(controller.getFailure('tab')).toBeNull()
})
it('requires a current desktop challenge, refuses stale navigation and never remembers an ephemeral partition', async () => {
  const { controller, clock, check } = fixture()
  expect(check()).toBe(false)
  const failure = controller.getFailure('tab')!
  expect(failure.canPersist).toBe(false)
  expect((await controller.proceed('tab', failure.challengeId)).ok).toBe(false)
  expect((await controller.proceed('tab', failure.challengeId, 'persistent')).ok).toBe(false)
  controller.onMainFrameNavigationStarted(3)
  expect((await controller.proceed('tab', failure.challengeId, 'session')).ok).toBe(false)
  check()
  const next = controller.getFailure('tab')!
  clock.time += 300001
  expect(await controller.proceed('tab', next.challengeId, 'session')).toEqual({
    ok: false,
    reason: 'expired'
  })
})
it('limits one load to the requesting tab and navigation, then drains reusable connections', async () => {
  const { controller, check, load, request, closeAllConnections } = fixture()
  expect(check()).toBe(false)
  const id = controller.getFailure('tab')!.challengeId
  expect((await controller.proceed('tab', id, 'once')).ok).toBe(true)
  expect(request(1, 4)).toBe(false)
  expect(request(1, 3)).toBe(true)
  expect(request(1, 3)).toBe(true)
  expect(request(2, 3)).toBe(false)
  expect(check()).toBe(true)
  expect(check(createSelfSignedCertForHost('service.example.test').cert)).toBe(false)
  load.resolve()
  await load.promise
  expect(closeAllConnections).toHaveBeenCalledOnce()
  expect(check()).toBe(false)
  expect(controller.list()).toEqual([])
  controller.onGuestRetired(3)
})
