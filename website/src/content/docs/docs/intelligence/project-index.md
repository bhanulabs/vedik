---
title: Project index
description: A persistent, incremental index that understands your whole project.
sidebar:
  order: 1
  badge:
    text: M2
    variant: note
---

<span class="status planned">Planned · M2–M3</span>

> **Vanta understands the whole project, not just the open file.**

JetBrains IDEs feel smart because they **index** the project: every file, symbol, reference and
dependency, kept on disk and updated incrementally. Vanta builds the same kind of index.

## Three layers, one model

| Layer | Knows | Speed | Confidence |
|---|---|---|---|
| **Tree-sitter** | Syntax of one file: declarations, calls, imports | Instant | Structural (approximate) |
| **Project index** | Relationships across all files, stored on disk | Fast queries | Shows where each fact came from |
| **Language servers (LSP)** | Types, overloads, resolved references | Slower | Authoritative |

The index merges the layers. Navigation works **immediately** from the structural pass and gets
**more precise** as the semantic pass catches up. Every result says whether it's *resolved* or
*approximate*.

## What it stores

| Index | Contents |
|---|---|
| Files | Paths, languages, content hashes |
| Symbols | Classes, functions, methods, variables, with stable identities |
| References | Where each symbol is used, and how |
| Dependencies | Imports, packages, module graph |
| Inheritance | Extends, implements, overrides |
| Semantic | Types and resolved symbols from language servers |

Storage is SQLite with full-text search, local to your machine.

## How it stays fast

- **Incremental:** change one file in a 50,000-file repo and only that file (plus what depends on
  it) is re-indexed.
- **Prioritized:** the open file first, then its imports, recent files, the rest of the project,
  and deep semantic enrichment last.
- **Background:** runs in its own process, throttles while you type, survives restarts and
  resumes after crashes.
- **Unsaved changes count:** queries see your unsaved edits, not just what's on disk.
- **Sensible defaults:** skips `node_modules`, `.git`, `build`, `.dart_tool`, `.venv` and similar.
  Generated files are indexed but marked as generated.

## Powered by the index

[Search Everywhere](/docs/intelligence/search-everywhere/) ·
[Find Usages, call & type hierarchy](/docs/intelligence/find-usages-and-hierarchies/) ·
dependency graph · unused code · circular dependencies · [AI context](/docs/ai/claude-agent/)
