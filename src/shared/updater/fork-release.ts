export const FORK_REPO = 'evanq123/orca-extended'
export const FORK_RELEASES = `https://github.com/${FORK_REPO}/releases`
export const FORK_VERSION = /^20\d\d\.(?:[1-9]|1[0-2])\.[1-9]\d{0,3}$/

const FORK_TAG =
  /^v(20\d{2})\.(\d{2})\.(\d{2})\.([1-9]\d*)\.orca\.((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/

export function parseForkTag(tag: string) {
  const match = FORK_TAG.exec(tag)
  if (!match) {
    return null
  }
  const [, year, month, day, iteration, upstream] = match
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  if (date.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) {
    return null
  }
  return { year: Number(year), month: Number(month), day: Number(day), iteration, upstream }
}

export function forkReleaseUrl(tag: string): string {
  return `${FORK_RELEASES}/tag/${tag}`
}

export function forkDownloadFeed(tag: string): string {
  return `${FORK_RELEASES}/download/${tag}`
}

export function forkAssetName(platform: string, arch: string): string | null {
  if (platform === 'linux' && arch === 'x64') {
    return 'orca-linux.AppImage'
  }
  if (platform === 'win32' && arch === 'x64') {
    return 'orca-windows-unsigned-x64.exe'
  }
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) {
    return `orca-macos-${arch}.dmg`
  }
  return null
}
