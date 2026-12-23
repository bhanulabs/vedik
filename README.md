# Vanta

**Familiar by default. Powerful by design.**

Vanta is an open-source, programmable development environment built on Code-OSS:

- **Programmable like Emacs:** every action is a command; configure everything in `vanta.config.ts`.
- **Modal like Vim, when you want it:** traditional editing by default, a real Vim engine as an option, plus Tree-sitter structural motions.
- **Project-aware like JetBrains:** a persistent, incremental index for Search Everywhere, Find Usages and hierarchies.
- **Compatible with VS Code:** extensions from Open VSX, including first-class Flutter/Dart support.
- **AI-native:** Claude as an agent using the same structured APIs as you.

> Status: early development (milestone M0). See [docs/PLAN.md](docs/PLAN.md).

## Building (Windows)

Prerequisites: Git, [fnm](https://github.com/Schniz/fnm) (Node version is in `.node-version`),
Python 3.12 via [uv](https://docs.astral.sh/uv/) (`uv python install 3.12 --default`), and
Visual Studio 2022 Build Tools with "Desktop development with C++" and the Spectre-mitigated libraries.

Also needed on Windows 11: **Smart App Control must be off**. Otherwise it blocks the
unsigned native modules a dev build compiles. You can also build inside WSL2.

```powershell
npm install -g pnpm@12               # Code-OSS pins pnpm 12.26.0 via packageManager
git clone --recurse-submodules <repo-url> vanta
cd vanta
. .\scripts\dev-env.ps1              # Node via fnm + PYTHON for node-gyp from uv
pnpm install                         # Vanta packages
pnpm test
node scripts/apply-product.mjs       # apply Vanta branding to code-oss
cd code-oss
pnpm install                         # Code-OSS deps (downloads Electron, builds native modules)
pnpm run compile                     # one-shot build; use `pnpm run watch` while developing
.\scripts\code.bat                   # launch Vanta (dev build)
```

## Repository layout

| Path | What |
|---|---|
| `code-oss/` | microsoft/vscode, pinned to a release tag |
| `product/` | Branding overlay merged into `code-oss/product.json` |
| `packages/` | Vanta engines (editor-api, editor-core, modal-engine, …) |
| `extensions/` | Built-in extensions hosting the engines in the workbench |
| `docs/` | Plan, ADRs, fork patch list |

## License

MIT. Code-OSS is MIT-licensed by Microsoft. Vanta is not affiliated with Microsoft.
