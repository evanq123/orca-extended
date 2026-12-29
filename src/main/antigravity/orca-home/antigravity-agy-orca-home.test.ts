import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// By default no key is saved in Orca's store.
const hasSavedKey = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../chat/antigravity-chat-api-key-store', () => ({ hasAntigravityChatApiKey: hasSavedKey }))
const { antigravityAgyOrcaAccount } = await import('./antigravity-agy-orca-home')
const { AcpListingRefused } = await import('../../acp/discovery/acp-listing-account')

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-orca-home-'))
  folders.push(path)
  return path
}

it.skipIf(process.platform === 'win32')(
  'refuses isolated OAuth and never traverses linked config or cache directories',
  async () => {
    const home = folder()
    const user = folder()
    const outside = join(folder(), 'outside.json')
    writeFileSync(outside, '{"outside":true}')
    mkdirSync(join(user, '.gemini', 'config'), { recursive: true })
    const gateway = JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    const userConfig = join(user, '.gemini', 'config', 'config.json')
    writeFileSync(userConfig, gateway)
    mkdirSync(join(home, 'config'), { recursive: true })
    const dest = join(home, 'config', 'config.json')
    symlinkSync(outside, dest)

    await expect(
      antigravityAgyOrcaAccount.prepare!(
        { GEMINI_HOME: home, HOME: user },
        { method: 'oauth-personal' }
      )
    ).rejects.toThrow('isolated session cannot be opened safely')
    expect(lstatSync(dest).isSymbolicLink()).toBe(true)
    expect(readFileSync(dest, 'utf8')).toBe('{"outside":true}')
    expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')

    // A symlinked <orca-home>/config -> ~/.gemini/config must be unlinked, preserving ~/.gemini/config/config.json.
    rmSync(join(home, 'config'), { recursive: true, force: true })
    symlinkSync(join(user, '.gemini', 'config'), join(home, 'config'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    expect(existsSync(join(home, 'config'))).toBe(false)
    expect(readFileSync(userConfig, 'utf8')).toBe(gateway)

    // A symlinked <orca-home>/antigravity-acp/cache must not delete acp-auth-state.json outside Orca home.
    const outsideCache = folder()
    const outsideState = join(outsideCache, 'acp-auth-state.json')
    writeFileSync(outsideState, '{"methodId":"gemini-api-key"}')
    symlinkSync(outsideCache, join(home, 'antigravity-acp', 'cache'), 'junction')
    await expect(
      antigravityAgyOrcaAccount.prepare!(
        { GEMINI_HOME: home, HOME: user },
        { method: 'oauth-personal' }
      )
    ).rejects.toThrow('isolated session cannot be opened safely')
    expect(readFileSync(outsideState, 'utf8')).toBe('{"methodId":"gemini-api-key"}')
  }
)

it('fails closed when ~/.gemini/antigravity-cli/settings.json is malformed under oauth-personal', async () => {
  const home = folder()
  const user = folder()
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(join(user, '.gemini', 'antigravity-cli', 'settings.json'), '{not-json')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
  ).rejects.toThrow('isolated session cannot be opened safely')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' },
      undefined,
      'listing'
    )
  ).rejects.toBeInstanceOf(AcpListingRefused)
  expect(existsSync(join(home, 'antigravity-acp', 'settings.json'))).toBe(false)
})
