import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const scriptPath = join(
  import.meta.dirname,
  '../../../../resources/linux/packaging/after-install.sh'
)
const scriptSource = readFileSync(scriptPath, 'utf8')
const removeScriptSource = readFileSync(join(dirname(scriptPath), 'after-remove.sh'), 'utf8')
const roots = []

// The postinst hardcodes /opt and /usr/bin; relocating them into a temp root lets the
// real script run unprivileged while keeping every guard and chmod under test.
function runRelocated(setup) {
  const root = mkdtempSync(join(tmpdir(), 'orca-after-install-'))
  roots.push(root)
  mkdirSync(join(root, 'opt'), { recursive: true })
  mkdirSync(join(root, 'usr/bin'), { recursive: true })
  setup(root)
  const relocated = scriptSource
    .replaceAll('/opt', `${root}/opt`)
    .replaceAll('/usr/bin', `${root}/usr/bin`)
  const relocatedPath = join(root, 'after-install.sh')
  writeFileSync(relocatedPath, relocated)
  execFileSync('bash', [relocatedPath])
  return root
}

const mode = (path) => lstatSync(path).mode & 0o7777
const has = (r, rel) => existsSync(join(r, rel))
const read = (r, rel) => readFileSync(join(r, rel), 'utf8')
const put = (r, rel, content, m) => {
  const p = join(r, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, content)
  if (m !== undefined) {
    chmodSync(p, m)
  }
}

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('after-install.sh permission hardening', () => {
  it('never chmods through a symlinked install root', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'victim'))
      // chmod via execFileSync after mkdir: umask would otherwise clear the write bits under test.
      execFileSync('chmod', ['777', join(r, 'victim')])
      symlinkSync(join(r, 'victim'), join(r, 'opt/Orca'))
    })
    expect(mode(join(root, 'victim'))).toBe(0o777)
  })

  it('never sets setuid through a planted chrome-sandbox symlink', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'opt/orca-ide'))
      writeFileSync(join(r, 'victim-bin'), '#!/bin/sh\n')
      symlinkSync(join(r, 'victim-bin'), join(r, 'opt/orca-ide/chrome-sandbox'))
    })
    expect(mode(join(root, 'victim-bin')) & 0o4000).toBe(0)
  })

  it('still strips group/world write bits and registers the CLI shim on a real tree', () => {
    const root = runRelocated((r) => {
      mkdirSync(join(r, 'opt/orca/resources/bin'), { recursive: true })
      writeFileSync(join(r, 'opt/orca/resources/bin/orca-ide'), '#!/bin/sh\n')
      execFileSync('chmod', ['755', join(r, 'opt/orca/resources/bin/orca-ide')])
      writeFileSync(join(r, 'opt/orca/resources/loose-file'), 'x')
      execFileSync('chmod', ['777', join(r, 'opt/orca/resources')])
      execFileSync('chmod', ['666', join(r, 'opt/orca/resources/loose-file')])
    })
    expect(mode(join(root, 'opt/orca/resources')) & 0o022).toBe(0)
    expect(mode(join(root, 'opt/orca/resources/loose-file')) & 0o022).toBe(0)
    // Case-insensitive: on macOS dev machines the /opt/Orca candidate matches this opt/orca tree first.
    expect(readlinkSync(join(root, 'usr/bin/orca-ide')).toLowerCase()).toBe(
      join(root, 'opt/orca/resources/bin/orca-ide').toLowerCase()
    )
  })

  it('chmods each find match per-path so a hardened parent precedes every child lstat', () => {
    // "{} +" batches paths and runs chmod after the whole walk, reopening the window where a
    // local user swaps an lstat-ed path for a symlink before root chmods it. The race itself
    // cannot be exercised deterministically, so pin the shape of the walk instead.
    expect(scriptSource).not.toContain('{} +')
    expect(scriptSource).toContain('-exec chmod go-w {} \\;')
  })
})

const [APT_D, YUM_D, ZYPP_D] = ['etc/apt/sources.list.d', 'etc/yum.repos.d', 'etc/zypp/repos.d']
const [DEB_KEY, DEB_SRC] = ['usr/share/keyrings/orca-ide.gpg', `${APT_D}/orca-ide.sources`]
const [RPM_KEY, YUM_REPO] = ['etc/pki/rpm-gpg/RPM-GPG-KEY-orca-ide', `${YUM_D}/orca-ide.repo`]
const ZYPP_REPO = `${ZYPP_D}/orca-ide.repo`
const PKG_DIR = 'opt/Orca/resources/linux/packaging'
const [PKG_GPG, PKG_ASC] = [
  `${PKG_DIR}/orca-archive-keyring.gpg`,
  `${PKG_DIR}/orca-archive-keyring.asc`
]
const PGP = (v) =>
  `-----BEGIN PGP PUBLIC KEY BLOCK-----\n${v}\n-----END PGP PUBLIC KEY BLOCK-----\n`
const RELOC_STR =
  '/opt /usr/bin/orca-ide /usr/share/keyrings /etc/apt /etc/pki /etc/yum.repos.d /etc/zypp/repos.d'

function mkRoot(pkgType) {
  const r = mkdtempSync(join(tmpdir(), 'orca-repo-packaging-'))
  roots.push(r)
  const makeDir = (d) => mkdirSync(join(r, d), { recursive: true })
  ;['usr/bin', 'usr/share', 'etc', APT_D, YUM_D, ZYPP_D].forEach(makeDir)
  const cfg = `#!/bin/sh\necho "apt_source_parts='${r}/${APT_D}/'"\necho "apt_sources_list='${r}/etc/apt/sources.list'"\n`
  const seed = [
    ['opt/Orca/resources/bin/orca-ide', '#!/bin/sh\n', 0o755],
    ['opt/Orca/resources/package-type', `${pkgType}\n`],
    [
      'opt/Orca/resources/app.asar.unpacked/out/package.json',
      JSON.stringify({ version: '2027.2.11' })
    ],
    [PKG_GPG, 'GPG-KEY-V1'],
    [PKG_ASC, PGP('V1')],
    ['mock-bin/apt-config', cfg, 0o755],
    ['mock-bin/dpkg', '#!/bin/sh\necho amd64\n', 0o755]
  ]
  seed.forEach(([rel, body, m]) => put(r, rel, body, m))
  return r
}

function runScript(source, name, r, args = [], env = {}) {
  const script = join(r, name)
  const body = RELOC_STR.split(' ').reduce((s, p) => s.replaceAll(p, `${r}${p}`), source)
  writeFileSync(script, body)
  const PATH = `${join(r, 'mock-bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`
  execFileSync('bash', [script, ...args], { env: { ...process.env, PATH, ...env } })
}

const install = (r, args, env) => runScript(scriptSource, 'after-install.sh', r, args, env)
const remove = (r, args) => runScript(removeScriptSource, 'after-remove.sh', r, args)

describe.skipIf(process.platform === 'win32')('fork package repository isolation', () => {
  it.each(['deb', 'rpm'])('leaves upstream sources and keys alone for %s', (type) => {
    const root = mkRoot(type)
    const paths = type === 'deb' ? [DEB_SRC, DEB_KEY] : [YUM_REPO, ZYPP_REPO, RPM_KEY]
    const args = type === 'deb' ? ['configure'] : ['1']
    install(root, args, { ORCA_ADD_REPOSITORY: '1' })
    for (const path of paths) {
      expect(has(root, path)).toBe(false)
      put(root, path, '# Managed by Orca\nexisting\n')
    }
    install(root, args, { ORCA_ADD_REPOSITORY: '1' })
    remove(root, type === 'deb' ? ['purge'] : ['0'])
    for (const path of paths) {
      expect(read(root, path)).toBe('# Managed by Orca\nexisting\n')
    }
  })
})
