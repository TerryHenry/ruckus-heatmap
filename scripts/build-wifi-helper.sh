#!/bin/sh
# Builds native/WifiScan.app (macOS only). Safe to re-run; skipped elsewhere.
[ "$(uname)" = "Darwin" ] || exit 0
cd "$(dirname "$0")/../native" || exit 0
command -v swiftc >/dev/null 2>&1 || { echo "[wifi-helper] swiftc not found (install Xcode command line tools) — local Wi-Fi scanning disabled"; exit 0; }
APP=WifiScan.app
rm -rf "$APP" && mkdir -p "$APP/Contents/MacOS"
swiftc -O -o "$APP/Contents/MacOS/wifiscan" wifiscan.swift -framework CoreWLAN -framework CoreLocation -framework AppKit || { echo "[wifi-helper] build failed"; exit 0; }
cp Info.plist "$APP/Contents/Info.plist"
codesign --force --deep -s - "$APP" 2>/dev/null && echo "[wifi-helper] built $APP"
