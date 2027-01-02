import { realpath, writeFile, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { ForkManifest } from './fork-manifest'

export async function rememberManagedUpdate(manifest: ForkManifest): Promise<boolean> {
  const image = process.env.ORCA_MANAGED_APPIMAGE
  if (!image) {
    return true
  }
  try {
    if (!process.env.APPIMAGE || (await realpath(process.env.APPIMAGE)) !== image) {
      return false
    }
    const path = join(dirname(image), `pending-${manifest.version}.json`)
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(manifest), { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
    return true
  } catch {
    return false
  }
}
