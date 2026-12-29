# Interference

Interference is an offline photo editor for Windows 11, macOS on Apple silicon and Linux. Combine exposure and color adjustments with dithering, pixel sorting, character art, and display emulation. The native Rust app processes images on your device.

**[Windows and Linux 0.2.0](https://github.com/gloomyweather/interference-desktop/releases/tag/v0.2.0)** · [Try the effects](https://interference-ex3.pages.dev/) · [Build from source](#build-from-source) · [Examples](#examples)

![Interference on Windows with a mountain landscape, histogram, and tone controls](examples/workspace.png)

## Installation

| Platform | Download | How to start |
| --- | --- | --- |
| macOS 11+ arm64 | [DMG](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0-macos/Interference-0.2.0-arm64.dmg) | Drag Interference into Applications, eject the image and open the app. |
| Windows 11 x64 | [Installer](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0/Interference-Setup-0.2.0-x64.exe) | Run the installer for your account, then open Interference from Start. |
| Windows 11 x64 | [Standalone EXE](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0/Interference.exe) | Run the executable directly. |
| Debian or Ubuntu amd64 | [DEB](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0/interference_0.2.0_amd64.deb) | Run `sudo apt install ./interference_0.2.0_amd64.deb` in the download folder. |
| Linux x86_64 | [AppImage](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0/Interference-0.2.0-x86_64.AppImage) | Run `chmod +x Interference-0.2.0-x86_64.AppImage`, then `./Interference-0.2.0-x86_64.AppImage`. |

The Mac package is signed ad hoc without Developer ID or notarization. Gatekeeper may block it. Check the [Mac checksum](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0-macos/Interference-0.2.0-arm64.dmg.sha256) with `shasum -a 256 -c Interference-0.2.0-arm64.dmg.sha256`.

Windows and Linux packages are **unsigned**. Windows may display an unknown publisher warning. Check your download against [SHA256SUMS.txt](https://github.com/gloomyweather/interference-desktop/releases/download/v0.2.0/SHA256SUMS.txt) with `sha256sum` on Linux or PowerShell on Windows.

```powershell
Get-FileHash .\Interference-Setup-0.2.0-x64.exe -Algorithm SHA256
```

Linux needs glibc 2.31 or newer, OpenGL, X11 or Wayland, and a desktop portal or Zenity for file dialogs. Without FUSE, run `APPIMAGE_EXTRACT_AND_RUN=1 ./Interference-0.2.0-x86_64.AppImage`.

### Moving from 0.1.0

Close the old app. In 0.2.0 press **Alt+F → Import Electron profile…** and select the folder containing `IndexedDB` or `Local Storage`. The usual location is `%APPDATA%\Interference` on Windows or `~/.config/Interference` on Linux. Check the import summary and reopen the same original image.

Import skips existing documents and presets with the same name. Keep the old profile and original photos until you have checked your edits. Some records, including external blobs, may be skipped. The [previous release](https://github.com/gloomyweather/interference-desktop/releases/tag/v0.1.0) remains available.

## Editing a photo

On macOS use Command in place of Control. Open a JPEG or PNG with **Ctrl+O**, drop it onto the editor, or paste it with **Ctrl+V**. Hold **Before / After** to compare the preview with the original.

| Tool | What you can do |
| --- | --- |
| **Adjust** · A | Adjust tone and color, apply Auto Enhance, or choose a dithering method and palette. |
| **Presets** | Save a set of adjustments for other photos or transfer the palette of a reference image. |
| **Crop & Transform** · C | Crop, rotate, straighten, flip, and correct perspective. |
| **Retouch & Local** · B | Paint exposure changes, adjust a selected area, heal blemishes, and correct red-eye. |
| **Lab** | Sort pixels, reduce colors, simulate datamoshing, render text, and emulate displays such as CRT and E-Ink. |

To try character art, open **Adjust → Lab → Character Art**, choose **ASCII Art**, and adjust **Character Size**. Smaller characters preserve more detail. Use **Ctrl+Z** to undo and **Ctrl+Shift+Z** to redo.

### Saving and exporting

Press **Ctrl+E** to open **Export**.

- **Save** stores the edit settings locally. Keep the original file and reopen it in the same profile to continue editing. The editor matches the file by its contents.
- **Save as Copy** writes a new image at the selected dimensions. PNG preserves transparency. JPEG uses a white background and offers adjustable quality.

Desktop and browser profiles are separate. The native profile lives in `%LOCALAPPDATA%\Interference\InterferenceNative\data` on Windows and `$XDG_DATA_HOME/interferencenative` (usually `~/.local/share/interferencenative`) on Linux. On macOS it lives in `~/Library/Application Support/Interference.InterferenceNative`. Uninstalling the app keeps this profile.

## Examples

<p align="center">
  <img src="examples/sepia.png" width="49%" alt="A desk with a record collection and terminal display rendered in a limited sepia palette">
  <img src="examples/green.png" width="49%" alt="A computer workstation rendered in four shades of green with a visible dither pattern">
</p>

<p align="center">
  <img src="examples/umbrella.png" width="49%" alt="A figure under an umbrella, with monochrome stippling and horizontal streaks across the sky">
  <img src="examples/character-art.png" width="49%" alt="An outdoor scene rendered in rows of light and dark ASCII characters">
</p>

## Build from source

Use stable Rust with edition 2024 support, tested with Rust 1.101.0. On Apple silicon install Xcode Command Line Tools and native Rust (tested with 1.100.1). On Windows install the MSVC build tools and Windows SDK. On Linux install a C toolchain, pkg-config and libxkbcommon development headers.

```sh
cargo run --manifest-path native/Cargo.toml --release --locked
cargo test --manifest-path native/Cargo.toml --release --locked
```

The desktop application is built from [native/](native/). The older Electron files in `desktop/` are retained for reference. The browser editor uses React, TypeScript, Canvas 2D and Web Workers. For browser development use Node.js 26.15.1, npm 11.21.3, `npm ci` and `npm run dev`.

| Command | Result |
| --- | --- |
| `npm run build` | Type-check and build the browser editor in `dist/`. |
| `.\native\packaging\windows.ps1` | Build the Windows executable and installer with NSIS 3. |
| `bash native/packaging/macos.sh` | Build and verify the arm64 app and DMG on macOS. |
| `bash native/packaging/linux.sh` | Build DEB and AppImage with GCC, binutils, curl, dpkg-deb, desktop-file-utils and squashfs-tools with zstd. |

### Tests

```sh
npx playwright install chromium --only-shell
npm test
```

Packages are written to `release/native/`. Run `bash native/tests/linux.sh` for the X11 checks with Xvfb, Openbox, xdotool, xclip, Zenity and ImageMagick 7. Use `--accessibility` with python3-dbus and AT-SPI. Run `.\native\tests\installer.ps1` in a Windows test account without an existing native installation.

## Third-party notices

[Desktop notices](native/THIRD-PARTY-NOTICES.txt) cover Rust dependencies, icons and fonts. [Browser notices](public/licenses/) cover the web editor.
