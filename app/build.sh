#!/bin/bash
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
DIST="$ROOT/dist"
APP="$DIST/Ding Publisher.app"
T="$(mktemp -d)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/src" "$APP/Contents/Resources/examples"

cat > "$APP/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Ding Publisher</string>
  <key>CFBundleDisplayName</key><string>Ding Publisher</string>
  <key>CFBundleIdentifier</key><string>com.zxding.ding-publisher</string>
  <key>CFBundleVersion</key><string>1.0.0</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleExecutable</key><string>DingPublisher</string>
  <key>CFBundleIconFile</key><string>DingPublisher</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

cp -R "$ROOT/src/." "$APP/Contents/Resources/src/"
cp -R "$ROOT/examples/." "$APP/Contents/Resources/examples/"

swiftc -O "$HERE/main.swift" -o "$APP/Contents/MacOS/DingPublisher"
swiftc -O "$HERE/make_icon.swift" -o "$T/make_icon" && "$T/make_icon" "$T/icon.png" --dock

mkdir "$T/i.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$T/icon.png" --out "$T/i.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$T/icon.png" --out "$T/i.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$T/i.iconset" -o "$APP/Contents/Resources/DingPublisher.icns"
codesign --force --sign - "$APP" >/dev/null 2>&1 || true

rm -f "$DIST/Ding-Publisher-v1.0.0-macOS.zip"
(cd "$DIST" && ditto -c -k --sequesterRsrc --keepParent "Ding Publisher.app" "Ding-Publisher-v1.0.0-macOS.zip")
rm -rf "$T"
echo "Built $APP and $DIST/Ding-Publisher-v1.0.0-macOS.zip"
