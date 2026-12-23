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
| `test/e2e/` | End-to-end tests that drive Vanta itself |

## Everyday commands

```powershell
. .\scripts\dev-env.ps1       # Node via fnm; PYTHON for node-gyp from uv
pnpm install
pnpm test                     # all package tests
pnpm -r build                 # packages + the vanta-core extension
pnpm --filter @vanta/website dev   # this website at http://localhost:4321
```

Full build instructions: [Installation](/docs/start/installation/).

## Flutter acceptance test

```powershell
pnpm test:flutter-acceptance           # add -- --keep to keep the app, profile and logs
```

Checks that Flutter in Vanta works with the same steps as VS Code. It runs Vanta from source with a
throwaway profile, installs Dart-Code from Open VSX into it, creates an app with *Flutter: New
Project*, then runs it on the desktop device, hot-reloads an edit, stops at a breakpoint in
`build()` (call stack, variables, evaluate), stops the app and runs the tests from the Test
Explorer. Each step is verified from the Debug Adapter Protocol traffic, which is saved as
`dap.log` when a check fails.

It needs `flutter` on `PATH` with this OS's desktop toolchain (`flutter doctor`), and builds of
Vanta and Code-OSS. The first desktop build takes a few minutes. Run it after upstream merges and
changes to the Flutter preset.

## Ground rules

- **Engines stay headless.** Don't import `vscode` or workbench code in `packages/`.
- **Every action is a command.** Don't implement an action once for the keyboard and again for
  the palette.
- **Behavior has tests.** For example, structural selection is tested against real grammars, and
  incremental parsing is fuzz-tested against full parses.
- **Changes inside `code-oss/` need a reason** and an entry in `docs/fork-patches.md`.
- **Significant decisions get an ADR** in `docs/adr/`.
- **Docs are honest.** If a feature isn't shipped, mark it *Planned* with its milestone.
