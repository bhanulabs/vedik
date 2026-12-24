---
title: Installation
description: Build Vanta from source, run it, and build the Windows installer.
sidebar:
  order: 2
---

There are no published downloads yet: build Vanta from source, then either run it from the
checkout or [build the Windows installer](#build-the-windows-installer). Signed installers come
with the public alpha (see the [roadmap](/docs/project/roadmap/)).

## Prerequisites (Windows)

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

## Build and run

```powershell
git clone --recurse-submodules <repo-url> vanta
cd vanta
. .\scripts\dev-env.ps1            # Node via fnm; PYTHON for node-gyp from uv
pnpm install                       # Vanta packages
pnpm test
pnpm -r build                      # packages + the vanta-core extension
node scripts/apply-product.mjs     # apply Vanta branding to code-oss
node scripts/apply-patches.mjs     # apply Vanta source patches
cd code-oss
pnpm install                       # downloads Electron, builds native modules
pnpm run compile                   # use `pnpm run watch` while developing
cd ..
pnpm dev                           # build vanta-core, launch Vanta Dev
```

The first Code-OSS compile takes a few minutes. Day to day, `pnpm dev` is all you need:

| Command | Does |
|---|---|
| `pnpm dev` | Build the Vanta packages and vanta-core, launch Vanta Dev |
| `pnpm dev C:\src\my_flutter_app` | …and open a folder |
| `pnpm dev --oss` | Also rebuild the Code-OSS client (after changing `code-oss` or `patches/`) |
| `pnpm dev --no-build` | Launch only |

Other arguments go to the app, e.g. `--user-data-dir <dir>` for a fresh profile. After changing
vanta-core while it runs, rebuild (`pnpm -r build`) and run **Developer: Reload Window**.

## Build the Windows installer

After the steps above:

```powershell
pnpm package:windows               # ~20 min; add -- --skip-app to reuse the packaged app
```

This packages the minified app into `VSCode-win32-x64/` (next to `code-oss/`), adds `vanta-core` to
it as a built-in extension, and builds the per-user installer
`dist/installer/VantaUserSetup-x64-<version>.exe` with Inno Setup. `-- --target system` builds the
all-users installer instead.

The installer isn't code-signed yet, so Windows SmartScreen shows "Windows protected your PC" the
first time: choose **More info → Run anyway**. The installed app keeps its extensions in
`~/.vanta/extensions` next to your config, and its settings in `%APPDATA%\Vanta`.

## Verify

- The window title and data folders say **Vanta**.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd>. A "Hello from Vanta" notification appears.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>. The [leader popup](/docs/editing/leader-key/) opens.
- In the Extensions view, search for **Flutter**. Results come from Open VSX.
