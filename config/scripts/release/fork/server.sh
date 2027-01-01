#!/usr/bin/env bash
# Build the same pinned Node slot for verification and publication.
set -euo pipefail
: "${ORCA_LOCAL_BUILD_VERSION:?Missing server version}" "${TAG:?Missing release tag}"
if [[ "$TAG" == verification ]]; then
  TAG="v2027.01.01.1.orca.$(node -p "require('./package.json').version")"
fi
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { FORK_VERSION, parseForkTag } from './src/shared/updater/fork-release.ts'
import { readFileSync } from 'node:fs'
const parsed = parseForkTag(process.env.TAG)
assert.equal(parsed?.upstream, JSON.parse(readFileSync('package.json')).version)
assert.match(process.env.ORCA_LOCAL_BUILD_VERSION, FORK_VERSION)
assert.ok(process.env.ORCA_LOCAL_BUILD_VERSION.startsWith(`${parsed.year}.${parsed.month}.`))
JS
pnpm run build:orcad-prebuilds
pnpm run build:orcad-prebuilds --require-slots linux-x64-glibc
pnpm run build:orcad-template --targets linux-x64-glibc
scripts=config/scripts/orcad-distribution
archive=orca-server-linux-x64.tar.gz
node "$scripts/server-artifact/pack-orcad-server-artifact.mjs" --template out/orcad-template \
  --target linux-x64-glibc --expected-runtime node --out-dir dist
node "$scripts/server-artifact/smoke-orcad-server-artifact.mjs" --archive "dist/$archive"
cp "$scripts/install-orca-server.sh" dist/
(
  cd dist
  printf '# Orca %s %s\n' "$ORCA_LOCAL_BUILD_VERSION" "$TAG" > orca-server-sha256sums.txt
  cat "$archive.sha256" >> orca-server-sha256sums.txt
  sha256sum --check orca-server-sha256sums.txt
  root="orca-server-$ORCA_LOCAL_BUILD_VERSION-linux-x64"
  tar -xOzf "$archive" "$root/VERSION" | grep -Fx "orca $ORCA_LOCAL_BUILD_VERSION"
  tar -xOzf "$archive" "$root/orcad/out/package.json" | node --input-type=module -e '
    import {readFileSync} from "node:fs"
    import assert from "node:assert/strict"
    const stamp = JSON.parse(readFileSync(0))
    assert.equal(stamp.version, process.env.ORCA_LOCAL_BUILD_VERSION)
    assert.equal(stamp.commit, process.env.SOURCE_SHA)'
)
