---
title: Installation
description: Download Vedik for Windows or macOS, or build Vedik from source.
sidebar:
  order: 2
---

## Download (Windows)

<a href="https://github.com/bhanulabs/vedik/releases/download/v0.6.0-alpha.2/VedikUserSetup-x64-1.151.1.exe"><strong>Download Vedik for Windows</strong></a> (0.6.0-alpha.2, x64, about 300 MB) ·
[release notes](https://github.com/bhanulabs/vedik/releases/tag/v0.6.0-alpha.2)

Run `VedikUserSetup-x64-1.151.1.exe`. It installs for your user account, no administrator rights
needed, and adds Vedik to the Start menu (and, if you tick it, to the right-click menu and PATH).

:::caution[SmartScreen]
The installer isn't code-signed yet, so Windows SmartScreen may show "Windows protected your PC".
Choose **More info → Run anyway**. Signed installers come with the public beta (see the
[roadmap](/docs/project/roadmap/)).
:::

## Download (macOS)

<a href="https://github.com/bhanulabs/vedik/releases/download/v0.6.0-alpha.2/Vedik-arm64-1.151.1.dmg"><strong>Download Vedik for macOS</strong></a> (0.6.0-alpha.2, Apple silicon, about 480 MB) ·
[release notes](https://github.com/bhanulabs/vedik/releases/tag/v0.6.0-alpha.2)

Open `Vedik-arm64-1.151.1.dmg` and drag Vedik to Applications. There's no build for Intel Macs yet.

:::caution[First launch]
The app isn't signed with an Apple Developer ID yet, so macOS blocks it the first time. Open Vedik
once, then go to **System Settings → Privacy & Security** and choose **Open Anyway**.
:::

This is an alpha: expect rough edges, and please
[report issues](https://github.com/bhanulabs/vedik/issues). Linux builds come later; until then,
build from source.

## Updates

On Windows, Vedik updates itself from alpha 0.5.0 on. Earlier alphas (0.3 and 0.4) can't: download the newest installer once and run it over your current install, which keeps your settings, extensions and `~/.vedik`.

- A few seconds after startup, and every few hours, Vedik asks [vedik-editor.vercel.app](https://vedik-editor.vercel.app) whether there's a newer release. The request names only the build you run (its commit). Nothing about you or your projects is sent.
- A newer release downloads in the background and is checked against its SHA-256 checksum. Vedik then shows **Restart to Update** in the gear menu at the bottom left; the update installs when you restart.
- **Check for Updates…** (gear menu or command palette) checks now.
- To choose, set `update.mode`: `default` (check and download automatically), `start` (check only at startup), `manual` (only when you ask), or `none` (never check).

On macOS, Vedik can't update itself yet: download the new disk image and replace the app in Applications. macOS may then ask for your login password for "Vedik Safe Storage", which holds stored secrets such as extension sign-ins.

Updates come from [GitHub releases](https://github.com/bhanulabs/vedik/releases). While Vedik is in alpha, every release is a pre-release, so on Windows you get each alpha that has a Windows installer as it's published.

## Build from source

Run Vedik from a checkout, or [build the Windows installer](#build-the-windows-installer) yourself.

### Prerequisites (Windows)

| Tool | Version | Notes |
|---|---|---|
| Git | any recent | |
| [fnm](https://github.com/Schniz/fnm) | any | Selects the Node version pinned in `.node-version` (24.22.3) |
| pnpm | 12 | `npm install -g pnpm@12`. Code-OSS pins 12.26.0 |
| Python 3.12 | via [uv](https://docs.astral.sh/uv/) | `uv python install 3.12 --default`. Used by node-gyp |
| Visual Studio 2022 Build Tools | | "Desktop development with C++" plus the Spectre-mitigated libraries |

:::caution[Windows Smart App Control]
With Smart App Control on, Windows blocks the unsigned native modules that a development build
compiles ("An Application Control policy has blocked this file"). Turn it off under
**Windows Security → App & browser control → Smart App Control**, or build inside WSL2. Signed
release builds are not affected.
:::

### Build and run

```powershell
git clone --recurse-submodules <repo-url> vedik
cd vedik
. .\scripts\dev-env.ps1            # Node via fnm; PYTHON for node-gyp from uv
pnpm install                       # Vedik packages
pnpm test
pnpm -r build                      # packages + the vedik-core extension
node scripts/apply-product.mjs     # apply Vedik branding to code-oss
node scripts/apply-patches.mjs     # apply Vedik source patches
cd code-oss
pnpm install                       # downloads Electron, builds native modules
pnpm run compile                   # use `pnpm run watch` while developing
cd ..
pnpm dev                           # build vedik-core, launch Vedik Dev
```

The first Code-OSS compile takes a few minutes. Day to day, `pnpm dev` is all you need:

| Command | Does |
|---|---|
| `pnpm dev` | Build the Vedik packages and vedik-core, launch Vedik Dev |
| `pnpm dev C:\src\my_flutter_app` | …and open a folder |
| `pnpm dev --oss` | Also rebuild the Code-OSS client (after changing `code-oss` or `patches/`) |
| `pnpm dev --no-build` | Launch only |

Other arguments go to the app, e.g. `--user-data-dir <dir>` for a fresh profile. After changing
vedik-core while it runs, rebuild (`pnpm -r build`) and run **Developer: Reload Window**.

### Build the Windows installer

After the steps above:

```powershell
pnpm package:windows               # ~20 min; add -- --skip-app to reuse the packaged app
```

This packages the minified app into `VSCode-win32-x64/` (next to `code-oss/`), adds `vedik-core` to
it as a built-in extension, and builds the per-user installer
`dist/installer/VedikUserSetup-x64-<version>.exe` with Inno Setup. `-- --target system` builds the
all-users installer instead.

The installer isn't code-signed yet, so Windows SmartScreen shows "Windows protected your PC" the
first time: choose **More info → Run anyway**. The installed app keeps its extensions in
`~/.vedik/extensions` next to your config, and its settings in `%APPDATA%\Vedik`.

### Verify

- The window title and data folders say **Vedik**.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd>. A "Hello from Vedik" notification appears.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>. The [leader popup](/docs/editing/leader-key/) opens.
- In the Extensions view, search for **Flutter**. Results come from Open VSX.
