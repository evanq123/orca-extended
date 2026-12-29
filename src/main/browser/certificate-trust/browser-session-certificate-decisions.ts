import type { Session } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { join } from 'node:path'
import { z } from 'zod'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { toSecureCertificateEndpoint } from '../../../shared/browser/navigation/browser-url'
import type { BrowserCertificateException } from '../../../shared/browser/workspaces/browser-workspace-types'
import { MAX_CERTIFICATE_GRANTS, type CertificateTrustGrant } from './browser-certificate-challenge'
import { SUPPORTED_CERTIFICATE_ERROR } from './browser-certificate-identity'

const savedSchema = lazyZodSchema(() => {
  const digest = z.string().regex(/^[a-f0-9]{64}$/)
  return z
    .array(
      z.object({
        id: z.string().uuid(),
        partition: digest,
        profile: z.string().max(256),
        secureEndpoint: z.string().refine((value) => toSecureCertificateEndpoint(value) === value),
        leafCertificateSha256: digest,
        error: z.literal(SUPPORTED_CERTIFICATE_ERROR)
      })
    )
    .max(MAX_CERTIFICATE_GRANTS)
})
type Saved = z.infer<typeof savedSchema>[number]
type Temporary = CertificateTrustGrant & { id: string; profile: string }

function partitionKey(session: Session): string | null {
  return session.storagePath ? createHash('sha256').update(session.storagePath).digest('hex') : null
}

export class BrowserSessionCertificateDecisions {
  private readonly temporary = new Map<Session, Map<string, Temporary>>()
  private saved: Saved[] = []
  private path?: string

  private saving = false

  async configure(directory: string): Promise<void> {
    this.path = join(directory, 'browser-certificate-exceptions.json')
    this.saved = []
    this.temporary.clear()
    try {
      this.saved = savedSchema.parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (err) {
      if (!(err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
        this.path = undefined
        console.error('[browser] Certificate exceptions could not be read. Saved trust disabled.')
      }
    }
  }

  private async commit(next: Saved[]): Promise<void> {
    if (!this.path) {
      throw new Error('Certificate store unavailable')
    }
    const parsed = savedSchema.parse(next)
    // Serialize updates so a stale snapshot cannot undo a concurrent revocation.
    this.saving = true
    try {
      await writeFileDurable(
        durableWriteTempPath(this.path),
        this.path,
        JSON.stringify(parsed),
        0o600
      )
      this.saved = parsed
    } finally {
      this.saving = false
    }
  }

  canPersist(session: Session): boolean {
    return Boolean(this.path && partitionKey(session))
  }

  private find(session: Session, endpoint: string): Temporary | undefined {
    const key = partitionKey(session)
    return (
      this.temporary.get(session)?.get(endpoint) ??
      this.saved.find((row) => row.partition === key && row.secureEndpoint === endpoint)
    )
  }

  trusts(session: Session, identity: CertificateTrustGrant): boolean {
    const current = this.find(session, identity.secureEndpoint)
    return (
      current?.leafCertificateSha256 === identity.leafCertificateSha256 &&
      current.error === identity.error
    )
  }

  async accept(
    session: Session,
    identity: CertificateTrustGrant,
    persistent = false,
    profile = 'default'
  ): Promise<boolean> {
    if (this.saving || (persistent && identity.error !== SUPPORTED_CERTIFICATE_ERROR)) {
      return false
    }
    const key = partitionKey(session)
    const next = this.saved.filter(
      (row) => row.partition !== key || row.secureEndpoint !== identity.secureEndpoint
    )
    const row = { ...identity, profile, id: randomUUID() }
    if (persistent) {
      if (!key || !this.path) {
        return false
      }
      await this.commit([...next, { ...row, partition: key, error: SUPPORTED_CERTIFICATE_ERROR }])
      this.temporary.get(session)?.delete(identity.secureEndpoint)
    } else {
      const entries = this.temporary.get(session) ?? new Map<string, Temporary>()
      if (entries.size >= MAX_CERTIFICATE_GRANTS && !entries.has(identity.secureEndpoint)) {
        return false
      }
      if (next.length !== this.saved.length) {
        await this.commit(next)
      }
      entries.set(identity.secureEndpoint, row)
      this.temporary.set(session, entries)
    }
    return true
  }

  list(): BrowserCertificateException[] {
    const result: BrowserCertificateException[] = this.saved.map(
      ({ id, profile, secureEndpoint, leafCertificateSha256 }) => ({
        id,
        profile,
        secureEndpoint,
        leafCertificateSha256,
        scope: 'persistent'
      })
    )
    for (const entries of this.temporary.values()) {
      for (const { id, profile, secureEndpoint, leafCertificateSha256 } of entries.values()) {
        result.push({ id, profile, secureEndpoint, leafCertificateSha256, scope: 'session' })
      }
    }
    return result
  }

  async revoke(id: string, sessions: Set<Session>): Promise<Session[] | null> {
    if (this.saving) {
      return null
    }
    const saved = this.saved.find((row) => row.id === id)
    if (saved) {
      await this.commit(this.saved.filter((row) => row.id !== id))
      return [...sessions].filter((session) => partitionKey(session) === saved.partition)
    }
    for (const [session, entries] of this.temporary) {
      for (const [endpoint, row] of entries) {
        if (row.id === id) {
          entries.delete(endpoint)
          return [session]
        }
      }
    }
    return null
  }

  forget(session: Session): void {
    this.temporary.delete(session)
  }
}
