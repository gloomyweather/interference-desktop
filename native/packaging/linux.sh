#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-0}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cache=${XDG_CACHE_HOME:-$HOME/.cache}/interference-native/packages
mkdir -p "$cache" ../release/native
out=$(realpath ../release/native)
fetch() {
  local name=$1 url=$2 hash=$3
  if ! test -f "$cache/$name"; then
    curl -fsSL --retry 3 "$url" -o "$tmp/$name"
    echo "$hash  $tmp/$name" | sha256sum --check
    cp "$tmp/$name" "$cache/$name"
  fi
  echo "$hash  $cache/$name" | sha256sum --check
}

# Link only against the older ABI. No copy of glibc is distributed.
root=$tmp/sysroot
for pkg in libc6 libc6-dev; do
  hash=05f7264da867b37f4c5ce49266b558ea1e81e05a9464f623152fca70f3550282
  if [[ $pkg == libc6-dev ]]; then hash=e7f7b45d9c5cfcf37609f0b6efd3c645272c812144703af89dfd32218fcb0fd3; fi
  fetch "$pkg.deb" "https://deb.debian.org/debian/pool/main/g/glibc/${pkg}_2.31-13+deb11u11_amd64.deb" "$hash"
  dpkg-deb -x "$cache/$pkg.deb" "$root"
done
lib=$root/usr/lib/x86_64-linux-gnu
for f in "$lib"/*.so "$root"/lib64/*.so.2; do
  if [[ -L $f && $(readlink "$f") = /lib/* ]]; then ln -sfn "$root$(readlink "$f")" "$f"; fi
done
cargo rustc --release --locked --bin interference -- -C link-arg=-Wl,--allow-shlib-undefined \
  -C link-arg=--sysroot="$root" -C link-arg=-B"$lib/" -L native="$lib" -L native="$root/lib/x86_64-linux-gnu"
exe=${CARGO_TARGET_DIR:-target}/release/interference
abi=$(objdump -T "$exe" | grep -oE 'GLIBC_[0-9.]+' | sort -Vu | tail -1)
test "$(printf '%s\n' "$abi" GLIBC_2.31 | sort -V | tail -1)" = GLIBC_2.31
echo "Newest glibc symbol: $abi"
dir=$tmp/pkg
install -Dm755 "$exe" "$dir/usr/bin/interference"
install -Dm644 assets/icon.png "$dir/usr/share/icons/hicolor/256x256/apps/interference.png"
install -Dm644 -t "$dir/usr/share/doc/interference" ../public/licenses/{inter,jetbrains-mono,lucide}.txt
install -Dm644 -t "$dir/usr/share/doc/interference" THIRD-PARTY-NOTICES.txt
mkdir -p "$dir/usr/share/applications" "$dir/DEBIAN"
cat > "$dir/usr/share/applications/interference.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Interference
Comment=Edit photos locally
Exec=interference %f
Icon=interference
Terminal=false
Categories=Graphics;Photography;
MimeType=image/png;image/jpeg;
StartupWMClass=interference
EOF
desktop-file-validate "$dir/usr/share/applications/interference.desktop"
cat > "$dir/DEBIAN/control" <<'EOF'
Package: interference
Version: 0.2.0
Architecture: amd64
Maintainer: Interference
Depends: libc6 (>= 2.31), libgcc-s1, libgl1, libegl1, libx11-6, libxcursor1, libxrandr2, libxi6, libxkbcommon-x11-0, libwayland-client0, xdg-desktop-portal | zenity
Recommends: zenity
Description: Interference local photo editor for desktop Linux
EOF
deb=$out/interference_0.2.0_amd64.deb
dpkg-deb --root-owner-group --build "$dir" "$deb"

fetch runtime-x86_64 "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64" 2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
image=$out/Interference-0.2.0-x86_64.AppImage
mkdir "$tmp/AppDir"
mv "$dir/usr" "$tmp/AppDir/"
cd "$tmp/AppDir"
ln -s usr/bin/interference AppRun
cp usr/share/icons/hicolor/256x256/apps/interference.png .
ln -s interference.png .DirIcon
sed 's/^Exec=.*/Exec=AppRun %f/' usr/share/applications/interference.desktop > interference.desktop
desktop-file-validate interference.desktop
mksquashfs . "$tmp/root.squashfs" -noappend -all-root -no-xattrs -comp zstd -Xcompression-level 17 -quiet -no-progress
cat "$cache/runtime-x86_64" "$tmp/root.squashfs" > "$image"
chmod +x "$image"
sha256sum "$image" "$deb"
