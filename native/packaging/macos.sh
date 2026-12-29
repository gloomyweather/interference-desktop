#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -s) == Darwin && $(uname -m) == arm64 ]] || {
  echo "Run on Apple silicon with native Command Line Tools." >&2
  exit 1
}
out="$PWD/release/native"
mkdir -p "$out"
tmp=$(mktemp -d "$out/.macos.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
version=$(awk -F '"' '/^version = /{print $2; exit}' native/Cargo.toml)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
name="Interference-$version-arm64.dmg"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/native/target}"
cargo build --manifest-path native/Cargo.toml --release --locked
app="$tmp/disk/Interference.app"
res="$app/Contents/Resources"
bin="$app/Contents/MacOS/Interference"
mkdir -p "$res/licenses" "$(dirname "$bin")" "$tmp/AppIcon.iconset"
install -m 755 "$CARGO_TARGET_DIR/release/interference" "$bin"
[[ $(lipo -archs "$bin") == arm64 ]]
otool -L "$bin" | awk 'NR > 1 && $1 !~ /^\/(System\/Library|usr\/lib)\// {print; exit 1}'
cp native/THIRD-PARTY-NOTICES.txt "$res/"
cp public/licenses/{inter,jetbrains-mono,lucide}.txt "$res/licenses/"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ $scale == 2 ]]; then suffix=@2x; fi
    sips -Z "$((size*scale))" native/assets/icon.png --out \
      "$tmp/AppIcon.iconset/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$tmp/AppIcon.iconset" -o "$res/AppIcon.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Interference</string>
  <key>CFBundleExecutable</key><string>Interference</string>
  <key>CFBundleIdentifier</key><string>io.github.gloomyweather.interference</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.photography</string>
  <key>CFBundleDocumentTypes</key><array><dict>
    <key>CFBundleTypeName</key><string>JPEG or PNG image</string>
    <key>CFBundleTypeRole</key><string>Editor</string>
    <key>LSHandlerRank</key><string>Alternate</string>
    <key>LSItemContentTypes</key><array><string>public.jpeg</string><string>public.png</string></array>
  </dict></array>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
ln -s /Applications "$tmp/disk/Applications"
hdiutil create -quiet -fs HFS+ -format UDZO -volname Interference -srcfolder "$tmp/disk" "$tmp/$name"
hdiutil verify "$tmp/$name"
if [[ -e "$out/Interference.app" ]]; then
  [[ ! -L "$out/Interference.app" && $(plutil -extract CFBundleIdentifier raw "$out/Interference.app/Contents/Info.plist") == io.github.gloomyweather.interference ]]
  mv "$out/Interference.app" "$tmp/previous.app"
fi
mv "$app" "$out/"
mv -f "$tmp/$name" "$out/"
cd "$out"
shasum -a 256 "$name" > "$name.sha256"
shasum -a 256 -c "$name.sha256"
