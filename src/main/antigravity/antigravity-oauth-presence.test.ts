import { afterEach, expect, it, vi } from 'vitest'

const presence = vi.hoisted(() => vi.fn())
vi.mock('./login/agy-credential-presence', () => ({ agyCredentialPresence: presence }))

const {
  antigravityLaunchOauthPresent,
  antigravityOauthCredentialPresent,
  forgetAntigravityOauthPresence
} = await import('./antigravity-oauth-presence')

afterEach(() => {
  forgetAntigravityOauthPresence()
  presence.mockReset()
})

it('treats only a confirmed Google login as present', async () => {
  presence.mockResolvedValueOnce('present')
  await expect(antigravityOauthCredentialPresent('/home/me', { PATH: '/usr/bin' })).resolves.toBe(
    true
  )
  forgetAntigravityOauthPresence()
  presence.mockResolvedValueOnce('absent')
  await expect(antigravityOauthCredentialPresent('/home/me', { PATH: '/usr/bin' })).resolves.toBe(
    false
  )
  forgetAntigravityOauthPresence()
  presence.mockResolvedValueOnce('locked')
  await expect(antigravityOauthCredentialPresent('/home/me', { PATH: '/usr/bin' })).resolves.toBe(
    false
  )
})

it('never carries a confirmed login across credential stores or unified login slots', async () => {
  presence
    .mockResolvedValueOnce('present')
    .mockResolvedValueOnce('absent')
    .mockResolvedValueOnce('locked')
  const probe = (env: Record<string, string>) => antigravityOauthCredentialPresent('/home/me', env)
  expect(await probe({ AGY_UNIFIED_LOGIN: 'true' })).toBe(true)
  expect(await probe({ AGY_UNIFIED_LOGIN: 'false' })).toBe(false)
  expect(await probe({ AGY_UNIFIED_LOGIN: 'true', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' })).toBe(
    false
  )
})

it('discards invalidated login probes without clearing or overwriting a replacement', async () => {
  const probe = () => antigravityOauthCredentialPresent('/home/me', {}, () => 1_000)
  const first = Promise.withResolvers<string>()
  const second = Promise.withResolvers<string>()
  const latest = Promise.withResolvers<string>()
  presence
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(latest.promise)
    .mockResolvedValue('present')
  const oldest = probe()
  forgetAntigravityOauthPresence()
  const middle = probe()
  forgetAntigravityOauthPresence()
  const fresh = probe()
  first.resolve('present')
  expect(await oldest).toBe(false)
  const concurrent = probe()
  latest.resolve('absent')
  expect(await fresh).toBe(false)
  expect(await concurrent).toBe(false)
  second.resolve('present')
  expect(await middle).toBe(false)
  expect(await probe()).toBe(false)
})

it('asks for presence only on personal Google launches', async () => {
  presence.mockResolvedValue('present')
  await expect(
    antigravityLaunchOauthPresent('antigravity', { method: 'oauth-personal' }, { HOME: '/home/me' })
  ).resolves.toBe(true)
  await expect(
    antigravityLaunchOauthPresent('antigravity', { method: 'gemini-api-key' }, { HOME: '/home/me' })
  ).resolves.toBeUndefined()
  await expect(
    antigravityLaunchOauthPresent(
      'antigravity',
      { method: 'oauth-business', gcpProject: 'p', gcpLocation: 'global' },
      { HOME: '/home/me' }
    )
  ).resolves.toBeUndefined()
  await expect(
    antigravityLaunchOauthPresent('grok', { method: 'oauth-personal' }, { HOME: '/home/me' })
  ).resolves.toBeUndefined()
})
