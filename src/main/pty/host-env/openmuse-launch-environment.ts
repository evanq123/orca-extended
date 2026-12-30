export function stripStockMuseEnvironment(env: NodeJS.ProcessEnv): string[] {
  const blocked = new Set([
    'META_API_KEY',
    'MUSE_API_KEY',
    'MUSE_AUTH_TOKEN',
    'TBH_CREDENTIAL_BACKEND',
    'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
  ])
  for (const key of [...Object.keys(process.env), ...Object.keys(env)]) {
    if (/^(?:META_|MUSE_|TBH_|ORCA_DATA_ACCOUNT_)/i.test(key)) {
      blocked.add(key)
    }
  }
  for (const key of blocked) {
    delete env[key]
  }
  return [...blocked]
}
