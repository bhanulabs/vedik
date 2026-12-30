---
title: Roadmap
description: Milestones from foundation to public beta.
sidebar:
  order: 1
---

Vedik is built in milestones. Each ends with something you can use every day. Two tracks run in
parallel: **platform & editing**, and **code intelligence**.

| Milestone | Platform & editing | Code intelligence | Status |
|---|---|---|---|
| **M0 Foundation** | Code-OSS 1.151 fork, branding, Open VSX, Windows build | Tree-sitter and SQLite spikes | <span class="status available">Done</span> |
| **M1 Programmable core** | Commands, events, hooks, keymaps; `config.ts` runtime with hot reload and recovery; which-key | Syntax engine: incremental Tree-sitter, structural selection (Dart, TS, JS, Python) | <span class="status available">Done</span> |
| **M2 Daily driver (MVP)** | Vim mode ✓; structural text objects and jumps ✓; Flutter preset ✓; widget text object ✓ | File and symbol index ✓; **Search Everywhere** ✓; Riverpod providers ✓; Flutter acceptance test ✓ | <span class="status available">Done</span> |
| **M3 Project intelligence** | Onboarding walkthrough ✓, settings page ✓, Windows installer ✓, Vedik theme ✓, CI ✓; config API: typed commands, `editor.text`, `editor.cursor` ✓ | Word index + LSP confirmation ✓; **Find Usages** ✓; call and type hierarchy ✓; index extras: `tsconfig` paths and workspace packages, `pyproject.toml` roots and venv packages, pub dependencies, generated-file links ✓ | <span class="status available">Done</span> |
| **M4 Debug & refactor** | `editor.debug` API ✓, TS debug configs ✓, Smart Step Into ✓, frame → project index ✓ | Refactoring surface ✓, Safe Delete ✓, dependency graph and cycles ✓, unused-code detection ✓; Flutter and FastAPI debugged from config ✓ | <span class="status available">Done</span> |
| **M5 Plugins** | Native plugin API with permissions ✓, consent and the Plugins menu ✓, a process per plugin with Node's permission model ✓ | `editor.index` for config and plugins ✓ | <span class="status available">Done</span> |
| **M6 AI** | Agent tools ✓; Claude Code and Codex connected over MCP ✓ | Impact analysis over the index ✓ | <span class="status available">Done</span> |
| **M7 Ecosystem** (public beta) | Extension compatibility suite ✓, auto-update ✓, Python and Node.js presets ✓, signing | Go, Rust, Java adapters | <span class="status progress">In progress</span> |

## Now and next

M0–M6 are done, and the [downloadable alpha](/docs/start/installation/) 0.5.0 has all of them. In M7, the [extension compatibility suite](/docs/extensions/vscode-extensions/#tested-extensions) is done: 14 popular Open VSX extensions, checked across all five tiers. [Auto-update](/docs/start/installation/#updates) is done too, from alpha 0.5.0 on. So are workspace presets for [Python and FastAPI](/docs/languages/python/#the-python-preset) and [Node.js, React, Next.js and Vite](/docs/languages/typescript-javascript/#the-nodejs-preset), beside the Flutter one; they're in alpha 0.6.0 for macOS, and come to Windows in the next release. The next release also changes AI: Vedik no longer has its own Claude chat, and [Claude Code or Codex](/docs/ai/agents/) gets its project index and debugger as tools instead.

In order:

1. **Code signing** (M7), so Windows and macOS stop warning about Vedik.
2. **Go, Rust and Java** in the project index (M7).

The detailed plan, with exit criteria for each milestone, lives in
[`docs/PLAN.md`](https://github.com/bhanulabs/vedik/blob/main/docs/PLAN.md).
