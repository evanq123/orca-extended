import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BrowserSessionCertificateDecisions } from './browser-session-certificate-decisions'

const identity = (port: number) => ({
  secureEndpoint: `https://localhost:${port}`,
  leafCertificateSha256: `sha-${port}`,
  error: 'net::ERR_CERT_AUTHORITY_INVALID'
})

it('trusts only the exact endpoint, certificate and error, in its own session, until the session ends', () => {
  const decisions = new BrowserSessionCertificateDecisions()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: decisions key on session identity only.
  const profile = {} as Electron.Session
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: another profile or route partition is another session.
  const otherPartition = {} as Electron.Session
  const approved = identity(3443)
  expect(decisions.accept(profile, approved)).toBe(true)
  expect(decisions.trusts(profile, approved)).toBe(true)
  expect(decisions.trusts(profile, { ...approved, error: 'net::ERR_CERT_DATE_INVALID' })).toBe(
    false
  )
  expect(decisions.trusts(profile, { ...approved, leafCertificateSha256: 'sha-other' })).toBe(false)
  expect(decisions.trusts(profile, { ...approved, secureEndpoint: 'https://localhost:3444' })).toBe(
    false
  )
  expect(decisions.trusts(profile, { ...approved, secureEndpoint: 'https://127.0.0.1:3443' })).toBe(
    false
  )
  expect(decisions.trusts(otherPartition, approved)).toBe(false)
  decisions.forget(profile)
  expect(decisions.trusts(profile, approved)).toBe(false)
})

function profileAt(storagePath: string | null): Electron.Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only storagePath and session identity are read.
  return { storagePath } as Electron.Session
}

const pin = {
  secureEndpoint: 'https://test.internal:443',
  leafCertificateSha256: 'a'.repeat(64),
  error: 'ERR_CERT_AUTHORITY_INVALID'
}

it.each([
  '/home/example/Browser Profile',
  '/Users/example/Library/Application Support/Profile',
  String.raw`C:\Users\example\AppData\Roaming\Profile`
])('pins only the saved partition, endpoint, leaf and authority error at %s', (path) => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-trust-'))
  try {
    const decisions = new BrowserSessionCertificateDecisions()
    decisions.configure(dir)
    expect(decisions.accept(profileAt(null), pin, true)).toBe(false)
    const first = profileAt(path)
    expect(decisions.accept(first, pin, true)).toBe(true)
    const restarted = new BrowserSessionCertificateDecisions()
    restarted.configure(dir)
    const profile = profileAt(path)
    expect(restarted.trusts(profile, pin)).toBe(true)
    expect(restarted.trusts(profileAt(`${path}2`), pin)).toBe(false)
    expect(restarted.trusts(profile, { ...pin, secureEndpoint: 'https://test.internal:444' })).toBe(
      false
    )
    expect(
      restarted.trusts(profile, { ...pin, secureEndpoint: 'https://other.internal:443' })
    ).toBe(false)
    expect(restarted.trusts(profile, { ...pin, error: 'ERR_CERT_DATE_INVALID' })).toBe(false)
    const current = restarted.list()[0]
    const rotated = { ...pin, leafCertificateSha256: 'b'.repeat(64) }
    expect(restarted.trusts(profile, rotated)).toBe(false)
    expect(restarted.accept(profile, rotated, true)).toBe(true)
    expect(restarted.trusts(profile, pin)).toBe(false)
    const sessions = new Set([profile, profileAt(null)])
    expect(restarted.revoke(current.id, sessions)).toBeNull()
    expect(restarted.revoke(restarted.list()[0].id, sessions)).toEqual([profile])
    decisions.configure(dir)
    expect(decisions.list()).toEqual([])
    expect(decisions.trusts(profile, rotated)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('retains no saved exception after changing to session-only approval', () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-trust-'))
  try {
    const profile = profileAt('profile')
    const decisions = new BrowserSessionCertificateDecisions()
    decisions.configure(dir)
    decisions.accept(profile, pin, true)
    decisions.accept(profile, { ...pin, leafCertificateSha256: 'c'.repeat(64) })
    expect(decisions.list().map((row) => row.scope)).toEqual(['session'])
    decisions.configure(dir)
    expect(decisions.list()).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
