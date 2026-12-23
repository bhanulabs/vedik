---
title: Architecture
description: How Vanta is put together.
sidebar:
  order: 2
---

Two principles drive the design:

1. **Vanta is a programmable platform whose default application happens to be a code editor.**
   Keyboard, mouse, config, plugins and AI agents all go through **one** command system.
2. **Vanta understands the whole project, not just the open file.**

## Layers

```
┌──────────────── Code-OSS workbench (UI, Monaco) ─────────────────┐
│ Editor · leader popup · Search Everywhere · Find Usages · Debug  │
└───────────────────────────▲──────────────────────────────────────┘
                            │ editor-api (versioned)
┌───────────────────────────┴──────────────────────────────────────┐
│ Programmable environment: commands · keymaps · events · hooks    │
└──┬─────────┬──────────────┬──────────────┬──────────┬───────────┘
   │         │              │              │          │
 modal    syntax-engine → code-intelligence ← language  debug     plugins
 engine   (Tree-sitter)     (index, SQLite)   (LSP)     (DAP)
                                   │
                              ai-engine (Claude)
```

## Packages

| Package | Role | Status |
|---|---|---|
| `@vanta/editor-api` | Public, versioned types | <span class="status available">Available</span> |
| `@vanta/editor-core` | Command registry, event bus, hooks, layered keymap engine | <span class="status available">Available</span> |
| `@vanta/syntax-engine` | web-tree-sitter, incremental documents, structural selection and text objects | <span class="status available">Available</span> |
| `@vanta/config` | `defineConfig` and the config types | <span class="status available">Available</span> |
| `@vanta/config-runtime` | Bundles `config.ts` (esbuild), runs it in its own process, typed RPC | <span class="status available">Available</span> |
| `vanta-core` (built-in extension) | Hosts all of the above in the workbench | <span class="status available">Available</span> |
| `@vanta/modal-engine` | Headless Vim engine: modes, motions, operators, text objects, registers, macros | <span class="status available">Available</span> |
| `code-intelligence` | Indexer (own process, parse worker threads), SQLite/FTS5 storage, import graph, fuzzy search | <span class="status progress">M2 ✓ · graphs M3</span> |
| `language-engine` | LSP enrichment, refactoring | <span class="status planned">M3–M4</span> |
| `debug-engine` | Debug API over Code-OSS's DAP | <span class="status planned">M4</span> |
| `plugin-runtime` | Native plugins, permissions | <span class="status planned">M5</span> |
| `ai-engine` | Claude agent tools, context engine | <span class="status planned">M6</span> |

## Rules

- **Thin fork.** Features live in packages and built-in extensions outside `code-oss/`. Every
  in-tree change is listed in `docs/fork-patches.md`.
- **Engines are headless.** No engine imports Monaco or workbench UI code, so each one is testable
  in plain Node.
- **Nothing heavy on the UI thread.** Parsing, indexing and config all run in separate processes.
- **No native modules in Vanta's own code.** Tree-sitter runs as WebAssembly. That avoids Electron
  rebuilds and Windows application-control issues.

## Decision records

| ADR | Decision |
|---|---|
| [0001](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0001-code-oss-fork-and-upstream.md) | Thin Code-OSS fork, pinned upstream tags, Open VSX |
| [0002](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0002-command-system-single-source-of-truth.md) | The command registry is the single source of truth |
| [0003](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0003-config-runtime.md) | Config in an isolated, trusted process, with recovery mode |
| [0004](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0004-modal-input-precedence.md) | Hybrid editing and modal key precedence |
| [0005](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0005-tree-sitter-integration.md) | web-tree-sitter in Vanta's own processes; Dart grammar built in-repo |
