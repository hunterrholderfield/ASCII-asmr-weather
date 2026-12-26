#!/usr/bin/env bash
# Builds every download into dist/.
#
#   scripts/dist.sh              Linux: all systems. macOS and Windows: that system only.
#   scripts/dist.sh win linux    Only the systems named (win, mac, linux).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

host=$(uname -s)
if [ $# -eq 0 ]; then
  case "$host" in
    Linux) set -- win mac linux ;;
    Darwin) set -- mac ;;
    *) set -- win ;;
  esac
fi

for file in index.html style.css app.js rain.js sky.js drift.js sun.js scene.js sound.js; do
  [ -f "src/renderer/$file" ] || { echo "Missing src/renderer/$file" >&2; exit 1; }
done

[ -d node_modules/electron-builder ] || npm ci

# rcodesign gives macOS apps the ad-hoc signature that Apple Silicon requires.
get_rcodesign() {
  local version=0.29.0 arch sum
  arch=$(uname -m)
  case "$arch" in
    x86_64) sum=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002 ;;
    aarch64) sum=4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f ;;
    *) echo "No rcodesign download for $arch; set RCODESIGN to its path." >&2; exit 1 ;;
  esac
  local name="apple-codesign-$version-$arch-unknown-linux-musl"
  local cache="$PWD/node_modules/.cache/rcodesign"
  RCODESIGN="$cache/$name/rcodesign"
  if [ ! -x "$RCODESIGN" ]; then
    mkdir -p "$cache"
    curl -fsSL --retry 3 -o "$cache/$name.tar.gz" \
      "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F$version/$name.tar.gz"
    echo "$sum  $cache/$name.tar.gz" | sha256sum -c - >/dev/null
    tar -xzf "$cache/$name.tar.gz" -C "$cache"
  fi
  export RCODESIGN
}

mkdir -p dist
for target in "$@"; do
  case "$target" in
    win) rm -rf dist/win-unpacked dist/ASCII-Seasons-Weather-*-windows-* ;;
    linux) rm -rf dist/linux-unpacked dist/ASCII-Seasons-Weather-*-linux-* ;;
    mac)
      rm -rf dist/mac dist/mac-arm64 dist/ASCII-Seasons-Weather-*-macos-*
      if [ "$host" = Linux ] && [ -z "${RCODESIGN:-}" ]; then get_rcodesign; fi
      ;;
    *) echo "Unknown target: $target (use win, mac or linux)" >&2; exit 1 ;;
  esac
  npx --no-install electron-builder "--$target" --publish never
done

cd dist
rm -f -- *.blockmap
files=(ASCII-Seasons-Weather-*)
if command -v sha256sum >/dev/null; then sha256sum "${files[@]}"; else shasum -a 256 "${files[@]}"; fi > SHA256SUMS.txt
echo
ls -lh ASCII-Seasons-Weather-* SHA256SUMS.txt
