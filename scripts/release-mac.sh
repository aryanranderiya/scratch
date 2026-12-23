#!/usr/bin/env bash
# Build, sign, notarize and package Scratch for distribution outside the App Store.
#
#   scripts/release-mac.sh                 signed and notarized DMG
#   SKIP_NOTARIZE=1 scripts/release-mac.sh signed DMG, no notarization
#
# Needs a "Developer ID Application" certificate in the keychain and, to notarize,
# a stored login: xcrun notarytool store-credentials "$NOTARY_PROFILE"
set -euo pipefail
cd "$(dirname "$0")/.."

IDENTITY="${APPLE_SIGNING_IDENTITY:-Developer ID Application}"
NOTARY_PROFILE="${NOTARY_PROFILE:-scratch-notary}"
VERSION="$(node -p 'require("./package.json").version')"
APP="src-tauri/target/release/bundle/macos/Scratch.app"
OUT="src-tauri/target/release/bundle/dmg"
DMG="$OUT/Scratch_${VERSION}_$(uname -m | sed s/arm64/aarch64/).dmg"

# Tauri signs with the hardened runtime. Static OpenSSL keeps Homebrew's out of the app.
OPENSSL_STATIC=1 APPLE_SIGNING_IDENTITY="$IDENTITY" pnpm tauri build --bundles app
codesign --verify --deep --strict "$APP"
if otool -L "$APP/Contents/MacOS/scratch" | grep -E '/(opt/homebrew|usr/local)/'; then
	echo "error: the app links a Homebrew library and would not start on other Macs" >&2
	exit 1
fi

notarize() {
	xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" --wait
}

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# Staple the app as well as the DMG, so it opens offline once copied out.
if [[ -z "${SKIP_NOTARIZE:-}" ]]; then
	ditto -c -k --keepParent "$APP" "$STAGE/Scratch.zip"
	notarize "$STAGE/Scratch.zip"
	xcrun stapler staple "$APP"
fi

mkdir -p "$OUT" "$STAGE/dmg"
ditto "$APP" "$STAGE/dmg/Scratch.app"
ln -s /Applications "$STAGE/dmg/Applications"
hdiutil create -volname Scratch -srcfolder "$STAGE/dmg" -ov -format UDZO "$DMG"
codesign --sign "$IDENTITY" --timestamp "$DMG"

if [[ -z "${SKIP_NOTARIZE:-}" ]]; then
	notarize "$DMG"
	xcrun stapler staple "$DMG"
	spctl --assess --type open --context context:primary-signature --verbose "$DMG"
fi
shasum -a 256 "$DMG"
