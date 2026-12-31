// Bundle with esbuild and run in Electron with a disposable user data directory.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow } from 'electron'
import { BrowserCertificateTrustController } from '../../../../src/main/browser/certificate-trust/browser-certificate-trust-controller'
import { createSelfSignedCertForHost } from '../../../../src/main/network/node-env-proxy-fetch.test-fixture'

const host = 'service.example.test'
app.enableSandbox()
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('host-resolver-rules', `MAP ${host} 127.0.0.1`)
app.commandLine.appendSwitch('no-proxy-server')

async function verify() {
  assert(app.commandLine.hasSwitch('user-data-dir'), 'Use an isolated test profile')
  await app.whenReady()
  const server = createServer(createSelfSignedCertForHost(host), (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    response.end('<title>online</title>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `https://${host}:${server.address().port}`
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:tls-test' } })
  const guest = win.webContents
  const session = guest.session
  async function setup() {
    const controller = new BrowserCertificateTrustController({
      resolveManagedGuestContext: () => ({ browserPageId: 'page', owner: 'desktop-webview' }),
      resolveWebContentsIdForPage: () => guest.id,
      resolveWebContents: () => guest,
      onFailureChanged: () => {}
    })
    await controller.configure(app.getPath('userData'))
    controller.installSessionRequestGuard(session)
    return controller
  }
  let trust = await setup()
  app.on(
    'certificate-error',
    (event, webContents, url, error, certificate, callback, isMainFrame) => {
      trust.handleCertificateError({
        event,
        webContents,
        url,
        error,
        certificate,
        callback,
        isMainFrame
      })
    }
  )
  guest.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      trust.onMainFrameNavigationStarted(guest.id)
    }
  })
  async function blocked(path) {
    await assert.rejects(guest.loadURL(url + path), { code: 'ERR_CERT_AUTHORITY_INVALID' })
    assert(trust.getFailure('page'), `missing challenge ${path}`)
  }
  async function approve(scope) {
    const id = trust.getFailure('page').challengeId
    assert.equal((await trust.proceed('page', id)).ok, false)
    const loaded = once(guest, 'did-finish-load')
    assert.equal((await trust.proceed('page', id, scope)).ok, true)
    await loaded
    assert.equal(guest.getTitle(), 'online')
    console.log(scope, 'approved and loaded')
  }
  await blocked('/first')
  await approve('once')
  if (process.platform === 'linux') {
    const status = await readFile(`/proc/${guest.getOSProcessId()}/status`, 'utf8')
    assert.match(status, /^NoNewPrivs:\s+1$/m, 'Renderer must prohibit privilege escalation')
    assert.match(status, /^Seccomp:\s+2$/m, 'Renderer must have a seccomp filter')
    console.log('Linux renderer verified with NoNewPrivs and seccomp filtering')
  }
  assert.equal(trust.list().length, 0)
  // The fence denies requests until Chromium has drained the socket pool.
  for (let i = 0; ; i++) {
    try {
      await blocked('/again')
      break
    } catch (error) {
      if (i >= 50 || error.actual?.code !== 'ERR_BLOCKED_BY_CLIENT') {
        throw error
      }
      await delay(50)
    }
  }
  await approve('session')
  await session.closeAllConnections()
  await guest.loadURL(`${url}/session`)
  assert.equal(trust.list()[0].scope, 'session')
  assert(await trust.revoke(trust.list()[0].id))
  await blocked('/revoked')
  await approve('persistent')
  await session.closeAllConnections()
  trust.removeSessionRequestGuard(session)
  trust = await setup()
  await guest.loadURL(`${url}/persisted`)
  assert.equal(trust.list()[0].scope, 'persistent')
  assert(await trust.revoke(trust.list()[0].id))
  await blocked('/done')
  console.log('One-time expiry, session, saved trust reload and revocation passed')
}

setTimeout(() => {
  console.error('Certificate check timed out')
  app.exit(1)
}, 60000)
verify().then(
  () => app.exit(0),
  (error) => {
    console.error(error)
    app.exit(1)
  }
)
