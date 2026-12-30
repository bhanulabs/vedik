---
title: Project index
description: A persistent, incremental index that understands your whole project.
sidebar:
  order: 1
  badge:
    text: M2
    variant: note
---

<span class="status available">Files, symbols, imports, identifiers, supertypes: available</span> <span class="status planned">Language-server facts stored in the index: planned</span>

> **Vedik understands the whole project, not just the open file.**

JetBrains IDEs feel smart because they **index** the project: every file, symbol, reference and
dependency, kept on disk and updated incrementally. Vedik builds the same kind of index.

## Three layers, one model

| Layer | Knows | Speed | Confidence |
|---|---|---|---|
| **Tree-sitter** | Syntax of one file: declarations, calls, imports | Instant | Structural (approximate) |
| **Project index** | Relationships across all files, stored on disk | Fast queries | Shows where each fact came from |
| **Language servers (LSP)** | Types, overloads, resolved references | Slower | Authoritative |

The index merges the layers. Navigation works **immediately** from the structural pass and gets
**more precise** as the semantic pass catches up. Every stored fact records its source.

## What it stores

| Index | Contents | Status |
|---|---|---|
| Files | Paths, languages, sizes, content hashes, generated flag | ✓ |
| Symbols | Classes, interfaces, enums, mixins, extensions, type aliases, functions, methods, constructors, getters/setters, fields, top-level variables, with container and a stable identity | ✓ Dart, TypeScript/JavaScript, Python |
| Dependencies | Imports, exports, `part`/`part of`, dynamic `import()`, resolved the way the toolchains do: `package:` URIs via `pubspec.yaml` and `package_config.json`; relative TS/JS paths, `tsconfig`/`jsconfig` `paths` and `baseUrl`, workspace packages (to their sources, not `dist`); Python relative and absolute modules from the roots in `pyproject.toml` | ✓ |
| Libraries | The packages your projects use, outside the workspace: Dart and Flutter packages from `pub get` (pub cache, Flutter SDK), and the declared dependencies installed in a Python project's `.venv` | ✓ |
| Generated files | Which source each generated file comes from (`part of`, or `user.g.dart` → `user.dart`) | ✓ |
| Supertypes | What each class, interface, mixin and enum extends, implements or mixes in, by name ([type hierarchy](/docs/intelligence/find-usages-and-hierarchies/#type-hierarchy)) | ✓ Dart, TypeScript/JavaScript, Python |
| Identifiers | Which names occur in which file (a word index). [Find Usages](/docs/intelligence/find-usages-and-hierarchies/) parses only those files and classifies each occurrence | ✓ Dart, TypeScript/JavaScript, Python |
| Riverpod | Providers and their `ref.watch/read/listen/…` uses | ✓ |
| Overrides | Which methods override which | Planned |
| Semantic | Types and resolved symbols from language servers, stored (today [Find Usages](/docs/intelligence/find-usages-and-hierarchies/) asks the language server on demand) | Planned |

Storage is SQLite (Node's built-in `node:sqlite`) with an FTS5 trigram index for substring search,
kept in the workspace's storage folder on your machine. Nothing leaves your computer.

## How it stays fast

- **Parallel:** files are parsed on a pool of worker threads (one per core, minus one for you).
  The VS Code source tree (15,000 files, 360,000 symbols, 1.6 million file–identifier pairs)
  indexes from scratch in about 30 seconds on an 8-core laptop.
- **Incremental:** on reopen, only files whose size or modification time changed are read, and
  only those whose content hash changed are re-parsed. The same 15,000 files rescan in about
  1.3 seconds.
- **Live:** creates, saves, deletes and renames on disk (including from git or other tools)
  update the index within a moment.
- **Prioritized:** the file in the active editor jumps to the front of the queue.
- **Isolated:** runs in its own process. A crash can't take the editor down, and the index
  restarts itself.
- **Libraries stay out of the way:** library symbols are searchable and type hierarchies reach
  into them (`MyApp` → `StatelessWidget`), but they rank below your code, show their package
  name, and Find Usages leaves them out. Tests, examples and docs of packages aren't indexed,
  and at most 40,000 library files are. When `pubspec.lock`, `pyproject.toml`, `tsconfig.json`
  or a `package.json` changes, the libraries and imports update without re-parsing your files.
- **Sensible defaults:** honors `.gitignore` files at every level, and skips `node_modules`, `.git`,
  `build`, `dist`, `.dart_tool`, `.venv`, `__pycache__` and similar. Generated files
  (`*.g.dart`, `*.freezed.dart`, `*_pb2.py`, `*.min.js`…) are indexed but rank below
  hand-written code. Files over 1 MiB are listed but not parsed.

## Status and control

The status bar shows a database icon when the index is current and a spinner with the
queue length while it works. Click it, or run **Vedik: Project Index Status** (leader
<kbd>v</kbd> <kbd>i</kbd>), to see counts (including indexed libraries), rescan, restart the index process or open the log.

In a generated file, **Vedik: Go to Generated File or Source** (leader <kbd>f</kbd> <kbd>g</kbd>)
opens the file it's generated from; in a source file it opens its generated files. Search,
Find Usages and hierarchies label generated code with its source: `generated from user.dart`.

## Not yet

- **Unsaved changes:** queries see what's on disk. Unsaved edits are indexed when you save.
- Semantic enrichment from language servers: resolved references stored in the index.
- Throttling while you type.
- Libraries of TypeScript/JavaScript projects (`node_modules`) aren't indexed: imports of
  workspace packages resolve to their sources, and the language server covers the rest.

## Powered by the index

[Search Everywhere](/docs/intelligence/search-everywhere/) ·
[Find Usages, call & type hierarchy](/docs/intelligence/find-usages-and-hierarchies/) (available) ·
dependency graph · unused code · circular dependencies · [tools for AI agents](/docs/ai/agents/)
