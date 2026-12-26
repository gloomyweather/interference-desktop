# Interference

Interference is a local photo editor for Windows 11. Combine exposure and color adjustments with dithering, pixel sorting, character art, and display emulation. The editor processes images on your device and works offline.

**[Download for Windows x64](https://github.com/gloomyweather/interference-desktop/releases/latest)** · [Build from source](#build-from-source) · [Examples](#examples)

![Interference on Windows with a mountain landscape, histogram, and tone controls](examples/workspace.png)

## Installation

Download `Interference-Setup-0.1.0-x64.exe` from the [release page](https://github.com/gloomyweather/interference-desktop/releases/tag/v0.1.0) and run it to install for your Windows account. The installer includes the runtime.

This release is **unsigned**. Windows may display an unknown publisher warning. To check the download, run the following command in PowerShell from the download folder and compare the result with the SHA-256 digest on the release page.

```powershell
Get-FileHash .\Interference-Setup-0.1.0-x64.exe -Algorithm SHA256
```

## Editing a photo

Open a JPEG or PNG with **Ctrl+O**, drop it onto the editor, or paste it with **Ctrl+V**. Hold **Before / After** to compare the preview with the original.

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

The Windows app and browser store edits and presets separately. Uninstalling the app leaves its profile in `%APPDATA%\Interference`. Deleting that profile or clearing browser site data removes the corresponding edits and presets.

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

Use Node.js 26.15.1 and npm 11.21.3. Windows packaging requires Windows 11 x64.

```sh
npm ci
npm run desktop
```

For browser development, run `npm run dev` and open the local address printed by Vite. Both versions use the same React and TypeScript editor. Canvas 2D and Web Workers handle rendering.

| Command | Result |
| --- | --- |
| `npm run build` | Type-check both projects and build the browser app in `dist/`. |
| `npm run win:dir` | Build the unpacked Windows app in `release/win-unpacked/`. |
| `npm run win` | Build the Windows app and the x64 installer in `release/`. |

### Tests

```sh
npx playwright install chromium --only-shell
npm test
```

On Windows, run `npm run test:desktop` to test the development app or `npm run test:win` after packaging. These tests use a temporary profile, synthetic images, and native file dialogs. Leave the desktop unlocked while they run.

## Third-party notices

[License texts](public/licenses/) cover the bundled fonts, icons, and JavaScript libraries. The Windows distribution also includes the Electron and Chromium notices.
