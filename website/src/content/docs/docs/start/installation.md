---
title: Installation
description: Build and run Vanta from source.
sidebar:
  order: 2
---

There are no installers yet. Vanta is built from source. Signed installers come with the public
alpha (see the [roadmap](/docs/project/roadmap/)).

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
.\scripts\code.bat --extensionDevelopmentPath=..\extensions\vanta-core
```

The first Code-OSS compile takes a few minutes. Later builds are incremental with `watch`.

## Verify

- The window title and data folders say **Vanta**.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd>. A "Hello from Vanta" notification appears.
- Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>. The [leader popup](/docs/editing/leader-key/) opens.
- In the Extensions view, search for **Flutter**. Results come from Open VSX.
