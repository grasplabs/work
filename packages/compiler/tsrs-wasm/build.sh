#!/usr/bin/env bash
# Builds tsrs.wasm, the type checker's module (src/type-check.ts), from
# tsrs's own source with tsrs's own build, changed in two ways only: its
# shadow stack, a build setting (`stack_size` below; upstream's is
# 80 MiB), and the small patches of its source in patches/, each of which
# says what it changes and why: the largest chunk its arena takes at once
# on wasm32 (max-chunk.patch), the most memory the module may grow to
# (max-memory.patch), and the size of a table of source texts on wasm32
# (source-texts.patch).
# `build.sh <out dir>` writes tsrs.wasm there, with tsrs's LICENSE and
# NOTICE (Apache-2.0), as its npm package ships them, and the patches. Run
# by the Build tsrs WASM workflow, which publishes them; installs and builds only
# download tsrs.wasm (wasm.ts), and CI's wasm job builds it again and
# compares. Needs git, rustup, Node.js, curl, jq and openssl.
#
# What the bytes depend on, each fixed by the commit or here: the source
# at the commit pin.json names (fetched by commit, and only while it is
# the commit tsrs's tag `v<version>` names);
# tsrs's Rust toolchain (its rust-toolchain.toml, an exact version) and
# Cargo.lock (`--locked`); its tools/wasm/build.sh, which sets the release
# profile, the target and the flags and runs wasm-opt; binaryen 133's
# wasm-opt, as tsrs's release job installs it; TypeScript's version
# stamped as that job stamps it (TSRS_TS_VERSION); the stack size; and
# the patches.
# It first builds tsrs's module exactly as tsrs releases it and, on the
# machine tsrs's release job builds on (Linux x86_64), fails unless that
# is the npm package's tsrs.wasm byte for byte, checked against the
# lockfile's integrity, before the patches touch the source: so the
# module shipped differs from upstream's in the stack size and the patches
# alone. Elsewhere (a Mac) the code's layout differs, so only the Linux
# build is the published one.
#
# The version is the catalog's `@tsrs/wasm` (pnpm-workspace.yaml,
# release.ts), the package whose JavaScript host runs the module: the
# build fails unless the commit is that version's source. A new tsrs:
# Renovate bumps the catalog, and CI fails until pin.json's `tsrs` is the
# commit of tsrs's tag `v<version>`; a push of that runs the Build tsrs
# WASM workflow, which publishes the build, and pin.json's `sha256` is
# then the one it prints. Should a patch no longer apply to the new
# source, the build says which: its own text says what to look for in
# tsrs's source now, to make it again against it or delete it.
#
# Back to tsrs's own module (once it ships settings for all of these):
# delete this folder, its workflow and action and CI's step, and read
# `@tsrs/wasm/tsrs.wasm` for the release in build.ts.
set -euo pipefail

# The shadow stack: 4 MiB. Measured in workerd (November 2026): every
# App in the repo 20 to 50 KB, an ERP-shaped App at the most one App
# holds 30 KB, a type-heavy one 171 KB, whole projects as large as
# apps/web 243 KB (17 times under it), the deepest code an isolate lets
# through 809 KB (a ternary nested 2,000 deep; 5 times under it). Past
# that depth V8's own stack, about 1 MB, runs out first, and the check
# stops with a plain build error that isn't kept, so the next build
# checks again (src/type-check.ts), as it does should this one run out.
# Upstream's 80 MiB matches native tsrs on 100,000-term expressions,
# which only run on a 256 MB engine stack (its notes/wasm-build.md); an
# isolate is charged for all of it, untouched or not.
stack_size=$((4 << 20))

here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$1"
out="$(cd "$1" && pwd)"
commit="$(jq -r .tsrs "$here/pin.json")"
version="$(node "$here/release.ts" --version)"
# Its real path, as rustc sees it (macOS's temporary folder is a link).
work="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$work"' EXIT

# The commit must be tsrs's own tag of the catalog's version, as tsrs
# serves it now: any commit is fetchable by its ID (a pull request's
# among them), and a check run from the fetched source would let the
# source vouch for itself. An annotated tag counts by its commit.
upstream=https://github.com/oxc-project/tsrs.git
tag="v${version%%-*}"
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "pin.json's tsrs, $commit, isn't a commit ID: set it to the commit of tsrs's tag $tag" >&2
  exit 1
fi
tagged="$(git ls-remote "$upstream" "refs/tags/$tag" "refs/tags/$tag^{}" |
  sort -k 2 | tail -n 1 | cut -f 1)"
if [ "$tagged" != "$commit" ]; then
  echo "pin.json's tsrs is $commit, but tsrs's tag $tag is ${tagged:-missing}: set pin.json's tsrs to the tag's commit" >&2
  exit 1
fi

git init --quiet "$work/tsrs"
cd "$work/tsrs"
git fetch --quiet --depth 1 "$upstream" "$commit"
git checkout --quiet FETCH_HEAD
source="$(node npm/build.mjs --print-version)"
if [ "$source" != "$version" ]; then
  echo "pin.json's tsrs commit $commit is the source of @tsrs/wasm $source, but the catalog's is $version: set pin.json's tsrs to the commit of tsrs's tag v${version%%-*}" >&2
  exit 1
fi

# The npm package of that version, by the lockfile's integrity.
integrity="$(grep -A1 "^  '@tsrs/wasm@$version':$" "$here/../../../pnpm-lock.yaml" | sed -nE 's/.*integrity: (sha512-[^}]+)\}.*/\1/p')"
curl -sSLf -o "$work/package.tgz" "https://registry.npmjs.org/@tsrs/wasm/-/wasm-$version.tgz"
if [ "sha512-$(openssl dgst -sha512 -binary "$work/package.tgz" | openssl base64 -A)" != "$integrity" ]; then
  echo "@tsrs/wasm $version from npm isn't the package pnpm-lock.yaml pins ($integrity)" >&2
  exit 1
fi
tar xzf "$work/package.tgz" -C "$work" package/tsrs.wasm

# binaryen 133, as tsrs's release job installs it (its Linux digest).
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    binaryen=x86_64-linux
    digest=2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489
    ;;
  Darwin-arm64)
    binaryen=arm64-macos
    digest=ad66da82ac13f163e424b1643f16c6dfcccc98b5966296b43e52d3cab04f84a8
    ;;
  *)
    echo "No pinned binaryen for $(uname -s) $(uname -m)" >&2
    exit 1
    ;;
esac
curl -sSLf -o "$work/binaryen.tgz" "https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-$binaryen.tar.gz"
echo "$digest  $work/binaryen.tgz" | shasum -a 256 -c - > /dev/null
tar xzf "$work/binaryen.tgz" -C "$work"
export PATH="$work/binaryen-version_133/bin:$PATH"

rustup toolchain install > /dev/null
rustup target add wasm32-wasip1 > /dev/null
export TSRS_TS_VERSION="$(node npm/build.mjs --print-typescript-nightly)"
# tsrs's release, as its release job builds it.
OUT="$work/upstream.wasm" tools/wasm/build.sh
upstream="$(shasum -a 256 "$work/upstream.wasm" | cut -d ' ' -f 1)"
published="$(shasum -a 256 "$work/package/tsrs.wasm" | cut -d ' ' -f 1)"
if [ "$(uname -s)-$(uname -m)" = Linux-x86_64 ] && [ "$upstream" != "$published" ]; then
  echo "tsrs's own build of $commit is $upstream, not the $published of @tsrs/wasm $version's tsrs.wasm: the build no longer reproduces tsrs's release" >&2
  exit 1
fi
echo "tsrs's own build: $upstream; @tsrs/wasm $version's tsrs.wasm: $published"
# Ours: the same, with the patches and the stack.
for patch in "$here"/patches/*.patch; do
  if ! git apply "$patch"; then
    echo "patches/$(basename "$patch") no longer applies to tsrs $version: its own text says what it changes; make it again against the new source, or delete it if tsrs does the same itself" >&2
    exit 1
  fi
done
TSRS_WASM_STACK_SIZE="$stack_size" OUT="$out/tsrs.wasm" tools/wasm/build.sh
cp LICENSE NOTICE "$here"/patches/*.patch "$out/"
