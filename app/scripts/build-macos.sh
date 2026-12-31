#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Build Magis for Apple Silicon Macs (M1 and later): Magis Desktop.app and a .dmg to install it.
# Run on an Apple Silicon Mac with macOS 11 or later:  bash app/scripts/build-macos.sh
#
# Needs: the Xcode command line tools (xcode-select --install), Rust (https://rustup.rs) and Node.js 20+.
# The engine's Python and GDAL are not built into the app (they're installed by pixi on first run, like on
# Windows), so the app stays Apache-2.0 and small.
#
# Signing (optional, for sharing the .dmg): set these before running, from your Apple Developer account.
#   APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
#   and, to notarize as well: APPLE_ID, APPLE_PASSWORD (an app-specific password) and APPLE_TEAM_ID
# Without them the app is ad-hoc signed: it runs on the Mac that built it; on another Mac, open it the first
# time with right-click > Open (or System Settings > Privacy & Security > Open Anyway).
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then echo "Run this on a Mac." >&2; exit 1; fi
if [[ "$(uname -m)" != "arm64" ]]; then echo "This builds for Apple Silicon. Run it on an M1 or later Mac (not under Rosetta)." >&2; exit 1; fi
command -v cargo >/dev/null || { echo "Install Rust first: https://rustup.rs" >&2; exit 1; }
command -v npm >/dev/null || { echo "Install Node.js 20 or later first: https://nodejs.org" >&2; exit 1; }
xcode-select -p >/dev/null 2>&1 || { echo "Install the Xcode command line tools first: xcode-select --install" >&2; exit 1; }

here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
rustup target add aarch64-apple-darwin >/dev/null
[[ -d node_modules ]] || npm ci
[[ -d ../enterprise/node_modules ]] || npm --prefix ../enterprise ci
# no Python caches in the app
find ../engine/magis_engine ../engine/magis -name __pycache__ -type d -prune -exec rm -rf {} +

if [[ -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then export APPLE_SIGNING_IDENTITY="-"; fi  # ad-hoc
npm run release:mac

echo
echo "The .dmg and the uninstaller are in release/macos (with release/RELEASE_NOTES.md)."
echo "Install: open the .dmg and drag Magis to Applications. The first start installs the engine (a few minutes)."
echo "Uninstall: double-click release/macos/Uninstall Magis Desktop.command."
echo "Magis Enterprise on this Mac: open -a \"Magis\" --args --enterprise"
