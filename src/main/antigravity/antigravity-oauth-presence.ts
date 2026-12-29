// agy ≥ 1.6.3 requires ACP authenticate before session/new. oauth-personal starts an interactive
// login when no stored credential exists. Only a confirmed, prompt-free native read authorizes it.

import { antigravityUnifiedLoginEnabled } from './credentials/native-credential-slot'
import {
  antigravityStoreFollowsKeychainLock,
  forcesAntigravityFileStore
} from './credentials/native-file-credentials'
import { agyCredentialPresence } from './login/agy-credential-presence'
import { savedChatAuthIsPersonal } from './chat/antigravity-chat-auth-method'
import { antigravityUserHome } from './chat/antigravity-chat-user-skills'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'

const PRESENCE_TTL_MS = 10_000

type CacheEntry = { present: boolean; until: number }

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<boolean>>()

const cacheKey = (homePath: string, env: Readonly<Record<string, string>>): string =>
  JSON.stringify([
    homePath,
    env.PATH,
    forcesAntigravityFileStore(env),
    antigravityStoreFollowsKeychainLock(env),
    antigravityUnifiedLoginEnabled(env),
    env.DBUS_SESSION_BUS_ADDRESS,
    env.XDG_RUNTIME_DIR
  ])

/** Drop cached credential checks after a login, logout, or account switch. */
export function forgetAntigravityOauthPresence(): void {
  cache.clear()
  inflight.clear()
}

/** True only for a confirmed Google login. Absent, locked, and probe failures are false. */
export async function antigravityOauthCredentialPresent(
  homePath: string,
  env: Readonly<Record<string, string>>,
  now: () => number = Date.now
): Promise<boolean> {
  const key = cacheKey(homePath, env)
  const cached = cache.get(key)
  if (cached && cached.until > now()) {
    return cached.present
  }
  const pending = inflight.get(key)
  if (pending) {
    return pending
  }
  const work: Promise<boolean> = agyCredentialPresence(homePath, {
    env,
    requireConfirmedCredentials: true,
    trustKeyringFallbackMarker: false
  })
    .then((presence) => {
      // Invalidation cannot cancel a keyring read. A stale result must neither authorize
      // its caller nor replace the new account's status.
      if (inflight.get(key) !== work) {
        return false
      }
      const present = presence === 'present'
      cache.set(key, { present, until: now() + PRESENCE_TTL_MS })
      return present
    })
    .catch(() => false)
    .finally(() => {
      if (inflight.get(key) === work) {
        inflight.delete(key)
      }
    })
  inflight.set(key, work)
  return work
}

/** `oauthPresent` for ACP `authMethod`. Undefined when this launch is not personal Google auth. */
export async function antigravityLaunchOauthPresent(
  agent: string,
  auth: AntigravityChatAuthConfig | undefined,
  env: Readonly<Record<string, string>>
): Promise<boolean | undefined> {
  if (agent !== 'antigravity') {
    return undefined
  }
  // A missing saved method is personal Google, matching `savedChatAuthMethod`.
  if (auth !== undefined && !savedChatAuthIsPersonal(auth)) {
    return undefined
  }
  return antigravityOauthCredentialPresent(antigravityUserHome(env), env)
}
