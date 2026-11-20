#!/bin/sh
# Builds "Hue Relay.app" into ~/Applications. Run from anywhere.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="$(dirname "$HERE")"
APP="$HOME/Applications/Hue Relay.app"

mkdir -p "$APP/Contents/MacOS"
swiftc -O -target arm64-apple-macos13 -o "$APP/Contents/MacOS/HueRelay" "$HERE/HueRelayMenu.swift"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Hue Relay</string>
  <key>CFBundleIdentifier</key><string>local.hue-relay.menu</string>
  <key>CFBundleExecutable</key><string>HueRelay</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>Hue Relay streams Lightkey's colors to your Hue Bridge.</string>
  <key>NSBluetoothAlwaysUsageDescription</key><string>Hue Relay drives your amaran lights over Bluetooth.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>HRProjectDir</key><string>$PROJECT</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$APP"
echo "Built $APP"
