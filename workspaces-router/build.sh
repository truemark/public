#!/usr/bin/env bash
# Usage: build.sh [app path]   (default: ~/Applications/WorkSpaces Router.app)
set -euo pipefail
cd "$(dirname "$0")"

app="${1:-$HOME/Applications/WorkSpaces Router.app}"
bin="$app/Contents/MacOS/workspaces-router"
mkdir -p "$app/Contents/MacOS"
cp Info.plist "$app/Contents/Info.plist"

# One binary for Apple Silicon and Intel, matching LSMinimumSystemVersion.
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos13.0" -o "$bin.$arch" main.swift
done
lipo -create -output "$bin" "$bin.arm64" "$bin.x86_64"
rm "$bin.arm64" "$bin.x86_64"

codesign --force --sign - "$app"
echo "Built $app"
