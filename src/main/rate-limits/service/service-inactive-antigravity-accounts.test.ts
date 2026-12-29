import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/antigravity/antigravity-usage-fetcher', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/antigravity/antigravity-usage-host-program', () => ({
  prepareHostAntigravityRunner: async () => {
    throw new Error('Unexpected inactive CLI start')
  }
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))

const START = Date.parse('2026-12-08T12:00:00Z')

function fakeCred(id: string, refreshToken = `ref-${id}`, accessToken = `access-${id}`): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const claims = {
    email: `${id}@example.com`,
    sub: `sub-${id}`,
    iss: 'https://accounts.google.com',
    email_verified: true
  }
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: accessToken,
      refresh_token: refreshToken,
      id_token: `${b64({ alg: 'none' })}.${b64(claims)}.sig`,
      expiry: '2026-12-08T13:00:00Z'
    }
  })
}

const makeAccount = (id: string, credentials = fakeCred(id)): StoredAntigravityAccount => ({
  id,
  authMethod: 'consumer',
  subject: `sub-${id}`,
  email: `${id}@example.com`,
  credentials,
  createdAt: START,
  updatedAt: START
})

function antigravityOk(usedPercent: number, updatedAt = Date.now()): ProviderRateLimits {
  const window = {
    usedPercent,
    windowMinutes: 10_080,
    resetsAt: START + 86_400_000,
    resetDescription: null
  }
  return {
    provider: 'antigravity',
    session: null,
    weekly: window,
    buckets: [{ name: 'Gemini models', group: 'Gemini models', ...window }],
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
  }
}

function createHarness(accounts: StoredAntigravityAccount[], activeCredential: string | null) {
  let vault: AntigravityAccountVault = {
    selectedAccountId: 'active',
    accounts: structuredClone(accounts)
  }
  let current = activeCredential
  const writes: AntigravityAccountVault[] = []
  const store: AntigravityAccountStore = {
    read: async () => structuredClone(vault),
    write: async (next) => {
      writes.push(structuredClone(next))
      vault = structuredClone(next)
    }
  }
  const backend: AntigravityCredentialBackend = {
    read: async () => (current ? parseAntigravityNativeCredential(current) : null),
    readWithoutPrompt: async () => ({
      credential: current ? parseAntigravityNativeCredential(current) : null
    }),
    write: async (contents) => {
      current = contents
    }
  }
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(
      new AntigravityAccountService(store, backend, () => Date.now())
    )
  )
  return {
    rateLimits,
    getVault: () => vault,
    writes
  }
}

afterEach(() => vi.useRealTimers())

it('leaves inactive accounts untouched during an active refresh, even on forced open', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  const active = makeAccount('active')
  const saved = makeAccount('saved')
  const { rateLimits, getVault, writes } = createHarness([active, saved], active.credentials)
  vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(10))
  try {
    await Promise.all([
      rateLimits.fetchInactiveAntigravityAccountsOnOpen(),
      rateLimits.refreshAntigravity({ allowDisabled: false }),
      rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
    ])
    const snapshot = await rateLimits.getState()
    expect(snapshot.antigravity?.weekly?.usedPercent).toBe(10)
    expect(snapshot.inactiveAntigravityReads).toEqual([{ accountId: 'saved', status: 'not-read' }])
    expect(getVault().accounts.find((account) => account.id === saved.id)).toEqual(saved)
    for (const write of writes) {
      expect(write.accounts.find((account) => account.id === saved.id)).toEqual(saved)
    }
    const afterRefresh = structuredClone(getVault())
    await rateLimits.fetchInactiveAntigravityAccountsOnOpen(true)
    expect(getVault()).toEqual(afterRefresh)
  } finally {
    rateLimits.stop()
  }
})
