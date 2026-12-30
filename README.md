# Vedik

[![CI](https://github.com/bhanulabs/vedik/actions/workflows/ci.yml/badge.svg)](https://github.com/bhanulabs/vedik/actions/workflows/ci.yml)

**Familiar by default. Powerful by design.**

Vedik is an open-source, programmable development environment built on Code-OSS:

- **Programmable like Emacs:** every action is a command; configure everything in `vedik.config.ts`.
- **Modal like Vim, when you want it:** traditional editing by default, a real Vim engine as an option, plus Tree-sitter structural motions.
- **Project-aware like JetBrains:** a persistent, incremental project index (files, symbols, imports; parsed in parallel, stored in SQLite) powering **Search Everywhere** today, Find Usages and hierarchies next.
- **Compatible with VS Code:** extensions from Open VSX, including first-class Flutter/Dart support.
- **Your AI agent:** Claude Code or Codex, with Vedik's project index and debugger as tools over MCP.

> Status: early development (milestone M0). See [docs/PLAN.md](docs/PLAN.md).

## Building (Windows)

Prerequisites: Git, [fnm](https://github.com/Schniz/fnm) (Node version is in `.node-version`),
Python 3.12 via [uv](https://docs.astral.sh/uv/) (`uv python install 3.12 --default`), and
Visual Studio 2022 Build Tools with "Desktop development with C++" and the Spectre-mitigated libraries.

Also needed on Windows 11: **Smart App Control must be off**. Otherwise it blocks the
unsigned native modules a dev build compiles. You can also build inside WSL2.

```powershell
npm install -g pnpm@12               # Code-OSS pins pnpm 12.26.0 via packageManager
git clone --recurse-submodules <repo-url> vedik
cd vedik
. .\scripts\dev-env.ps1              # Node via fnm + PYTHON for node-gyp from uv
pnpm install                         # Vedik packages
pnpm test
node scripts/apply-product.mjs       # apply Vedik branding to code-oss
node scripts/apply-patches.mjs       # apply Vedik source patches (patches/*.patch)
cd code-oss
pnpm install                         # Code-OSS deps (downloads Electron, builds native modules)
pnpm run compile                     # one-shot build; use `pnpm run watch` while developing
cd ..
pnpm dev                             # build Vedik packages + vedik-core, launch Vedik Dev
```

After that first setup, `pnpm dev` is all you need:

| Command | Does |
|---|---|
| `pnpm dev` | Build the Vedik packages and vedik-core, launch Vedik Dev |
| `pnpm dev C:\src\my_flutter_app` | …and open a folder |
| `pnpm dev --oss` | Also rebuild the Code-OSS client (after changing `code-oss` or `patches/`) |
| `pnpm dev --no-build` | Launch only |

Other arguments go to the app, e.g. `--user-data-dir <dir>` for a fresh profile. After changing
vedik-core while it runs, rebuild (`pnpm -r build`) and run **Developer: Reload Window**.

## Building (macOS)

Prerequisites: Git, Xcode or its Command Line Tools (`xcode-select --install`),
[nvm](https://github.com/nvm-sh/nvm), and Python 3.12 via [uv](https://docs.astral.sh/uv/)
(`uv python install 3.12`).

```bash
git clone --recurse-submodules <repo-url> vedik
cd vedik
nvm install "$(cat .node-version)"   # Code-OSS rejects other Node major versions
npm install -g pnpm@12.26.0          # installed per Node version
export PYTHON="$(uv python find 3.12)" npm_config_python="$(uv python find 3.12)"   # for node-gyp
pnpm install                         # Vedik packages
node scripts/apply-product.mjs       # apply Vedik branding to code-oss
node scripts/apply-patches.mjs       # apply Vedik source patches (patches/*.patch)
cd code-oss
pnpm install                         # Code-OSS deps (builds native modules)
pnpm run compile                     # also builds the built-in extensions, which `pnpm dev` doesn't
cd ..
pnpm dev                             # build Vedik packages + vedik-core, launch Vedik Dev
```

After that, run `nvm use "$(cat .node-version)"` in each new terminal, then `pnpm dev`. It takes the
same options as on Windows (see the table above).

- **`code-oss has no node_modules`:** the Code-OSS setup is incomplete. If `code-oss/` is empty, run
  `git submodule update --init --depth 1 code-oss`, then continue from `apply-product.mjs`.
- **`@vscode/ripgrep` fails with a 403:** GitHub's anonymous API limit is used up. Wait for it to
  reset (up to an hour), delete the empty `bin` folder in
  `code-oss/node_modules/.pnpm/@vscode+ripgrep@*/node_modules/@vscode/ripgrep/`, and run
  `pnpm install` again. If `bin` is left there, the retry skips the download without an error.
- **`fsevents@1.2.13` compile errors** don't stop the install or the build.
- **Another Code-OSS checkout on the same Mac** shares the dev profile
  (`~/Library/Application Support/code-oss-dev`). To keep them apart, use
  `pnpm dev --user-data-dir ~/.vedik-dev/user-data`.

To attach a debugger, run `pnpm dev --inspect-extensions=5870 --inspect=5875`: port 5870 is the
extension host (vedik-core), 5875 the main process.

To build a disk image, run `pnpm package:macos`. It writes `dist/installer/Vedik-<arch>-<version>.dmg`
for your Mac's architecture (see [docs/RELEASING.md](docs/RELEASING.md#macos)).

## Configuring Vedik

Run **Vedik: Open Config** (or click the ⚙ Vedik status bar item). It creates
`~/.vedik/config.ts` with typings, so you get completions as you type:

```ts
import { defineConfig } from 'vedik';

export default defineConfig({
  leader: 'space',
  commands: {
    'user.flutterTest': {
      title: 'Flutter: run tests',
      run: (editor) => editor.terminal.run('flutter test', { name: 'Flutter' }),
    },
  },
  keymaps: {
    leader: { 'u t': 'user.flutterTest', 'u r': 'flutter.hotReload' },
  },
  hooks: {
    afterFileSave: (file, editor) => editor.log(`Saved ${file.path}`),
  },
});
```

- **Saving reloads it instantly.** If it has an error, Vedik keeps running on defaults and
  points you at the line (recovery mode).
- The config runs in its own process. It is trusted code, like Emacs' `init.el`.
- **Leader popup:** `Ctrl+Alt+Space` opens a which-key menu (`f` file, `b` buffer, `w` window,
  `s` search, `e` syntax, `v` vedik, …). In Vim mode, `Space` opens it.
- **Vim mode:** run *Vedik: Toggle Vim Mode* (or set `vedik.vim.enabled`). Motions, operators,
  text objects, registers, `.` repeat, macros, `/` search and `:s`, plus Tree-sitter objects such as
  `daf`, `cia` and `]f`.
- **Search Everywhere:** `Ctrl+Alt+P` (or `SPC SPC`) finds files, symbols and commands from the
  project index.
- **Flutter preset:** open a Flutter project and Vedik offers the Dart-Code extension, then adds
  `SPC m` bindings (run, hot reload, devices, tests, build_runner, pub, wrap/unwrap widget), run
  configurations and tasks.
- **Python and Node.js presets:** in a Python project, `SPC m` debugs the FastAPI app (found
  automatically) or the current file, jumps to FastAPI routes, and runs pytest, Ruff and uv. In a
  Node.js project it starts and debugs the dev server, debugs the page in the browser (React,
  Next.js, Vite), and runs scripts with the project's package manager. In a workspace with several
  kinds of project, `SPC m` follows the file you're in.
- **Structural selection:** in Dart, TypeScript, JavaScript and Python, `Shift+Alt+→` / `←`
  expand and shrink the selection by syntax node (Tree-sitter), including whole Dart methods.
- `VEDIK_CONFIG_DIR` overrides the config folder.

## Repository layout

| Path | What |
|---|---|
| `code-oss/` | microsoft/vscode, pinned to a release tag |
| `product/` | Branding overlay merged into `code-oss/product.json` |
| `packages/` | Vedik engines (editor-api, editor-core, modal-engine, …) |
| `extensions/` | Built-in extensions hosting the engines in the workbench |
| `docs/` | Plan, ADRs, fork patch list, release steps (`RELEASING.md`), upstream merges (`UPSTREAM.md`) |
| `test/e2e/` | End-to-end tests driving Vedik (`pnpm test:flutter-acceptance`, `pnpm test:debug-acceptance`, `pnpm test:plugin-acceptance`, `pnpm test:agents-acceptance`, `pnpm test:compat` for Open VSX extensions, `pnpm test:update-acceptance` for auto-update, `pnpm test:preset-acceptance` for the Flutter, Python and Node.js presets side by side; set `VEDIK_APP` to a packaged `Vedik.exe` to test a release build) |
| `website/` | Landing page and user docs (Astro + Starlight) |

## Website

```powershell
. .\scripts\dev-env.ps1
pnpm --filter @vedik/website dev     # http://localhost:4321
pnpm --filter @vedik/website build   # static site in website/dist
```

## License

MIT. Code-OSS is MIT-licensed by Microsoft. Vedik is not affiliated with Microsoft.
