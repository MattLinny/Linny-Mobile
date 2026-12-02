#!/bin/sh
# Builds a self-contained "Hue Relay.app" (relay + Python bundled) into dist/, plus a zip to copy to other Macs.
#   macos/package.sh            build dist/Hue Relay.app and dist/Hue-Relay-<version>.zip
#   macos/package.sh --install  also copy the app to ~/Applications
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="$(dirname "$HERE")"
VERSION="1.2"
BUILD="$PROJECT/build"
DIST="$PROJECT/dist"
APP="$DIST/Hue Relay.app"
PY="$PROJECT/.venv/bin"

rm -rf "$BUILD" "$APP"
mkdir -p "$BUILD" "$DIST"

echo "1/5 Bundling the relay (PyInstaller)"
"$PY/pyinstaller" --version >/dev/null 2>&1 || "$PY/pip" install -q pyinstaller certifi >/dev/null
"$PY/pyinstaller" --noconfirm --clean --log-level ERROR --onedir --name hue-relay \
  --distpath "$BUILD/relay" --workpath "$BUILD/work" --specpath "$BUILD" --paths "$PROJECT" \
  --add-data "$PROJECT/hue_relay/web:hue_relay/web" --collect-data certifi \
  --collect-submodules bleak --hidden-import CoreBluetooth --hidden-import Foundation --hidden-import libdispatch \
  "$HERE/relay_entry.py"

echo "2/5 Compiling the app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -target arm64-apple-macos13 -o "$APP/Contents/MacOS/HueRelay" "$HERE/HueRelayMenu.swift"
cp -R "$BUILD/relay/hue-relay" "$APP/Contents/Resources/relay"

echo "3/5 Icon"
swift "$HERE/make_icon.swift" "$BUILD/icon.png"
ICONSET="$BUILD/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

echo "4/5 Info.plist and signing"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Hue Relay</string>
  <key>CFBundleDisplayName</key><string>Hue Relay</string>
  <key>CFBundleIdentifier</key><string>local.hue-relay.menu</string>
  <key>CFBundleExecutable</key><string>HueRelay</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHumanReadableCopyright</key><string>Streams Lightkey to Philips Hue</string>
  <key>NSLocalNetworkUsageDescription</key><string>Hue Relay receives Lightkey's DMX and streams it to your Hue Bridges.</string>
  <key>NSBluetoothAlwaysUsageDescription</key><string>Hue Relay drives your amaran lights over Bluetooth.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST
# Ad-hoc signature: runs here; other Macs need right-click > Open the first time (no Developer ID).
find "$APP/Contents/Resources/relay" -type f \( -name "*.so" -o -name "*.dylib" -o -perm -111 \) \
  -exec codesign --force --sign - {} \; 2>/dev/null || true
codesign --force --sign - "$APP"

echo "5/5 Zip"
ZIP="$DIST/Hue-Relay-$VERSION.zip"
rm -f "$ZIP"
ditto -c -k --keepParent "$APP" "$ZIP"

if [ "$1" = "--install" ]; then
  osascript -e 'quit app id "local.hue-relay.menu"' 2>/dev/null || true
  sleep 2
  rm -rf "$HOME/Applications/Hue Relay.app"
  ditto "$APP" "$HOME/Applications/Hue Relay.app"
  echo "Installed to ~/Applications/Hue Relay.app"
fi
du -sh "$APP" "$ZIP"
