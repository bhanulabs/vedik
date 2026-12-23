---
title: Contributing
description: How to work on Vanta.
sidebar:
  order: 3
---

Vanta is MIT-licensed and developed in the open. Contributions of every size are welcome: bug
reports, docs fixes, grammar queries, new engines.

## Repository layout

| Path | What |
|---|---|
| `code-oss/` | `microsoft/vscode` as a submodule, pinned to a release tag |
| `product/` | Branding overlay merged into `code-oss/product.json` |
| `packages/` | Vanta engines (TypeScript, tested with Vitest) |
| `extensions/vanta-core/` | Built-in extension hosting the engines in the workbench |
| `website/` | This site (Astro + Starlight) |
| `docs/` | Plan, architecture decision records, fork patch list |

## Everyday commands

```powershell
. .\scripts\dev-env.ps1       # Node via fnm; PYTHON for node-gyp from uv
pnpm install
pnpm test                     # all package tests
pnpm -r build                 # packages + the vanta-core extension
pnpm --filter @vanta/website dev   # this website at http://localhost:4321
```

Full build instructions: [Installation](/docs/start/installation/).

## Ground rules

- **Engines stay headless.** Don't import `vscode` or workbench code in `packages/`.
- **Every action is a command.** Don't implement an action once for the keyboard and again for
  the palette.
- **Behavior has tests.** For example, structural selection is tested against real grammars, and
  incremental parsing is fuzz-tested against full parses.
- **Changes inside `code-oss/` need a reason** and an entry in `docs/fork-patches.md`.
- **Significant decisions get an ADR** in `docs/adr/`.
- **Docs are honest.** If a feature isn't shipped, mark it *Planned* with its milestone.
