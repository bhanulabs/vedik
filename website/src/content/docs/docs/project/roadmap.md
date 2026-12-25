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
| **M3 Project intelligence** | Onboarding walkthrough ✓, settings page ✓, Windows installer ✓, Vedik theme ✓, CI ✓; config API: typed commands, `editor.text`, `editor.cursor` ✓ | Word index + LSP confirmation ✓; **Find Usages** ✓; call and type hierarchy ✓; index extras: `tsconfig` paths and workspace packages, `pyproject.toml` roots and venv packages, pub dependencies, generated-file links ✓ | <span class="status available">Done · alpha 0.3.0</span> |
| **M4 Debug & refactor** | `editor.debug` API ✓, TS debug configs ✓, Smart Step Into ✓, frame → project index ✓ | Refactoring surface ✓, Safe Delete ✓, dependency graph and cycles ✓, unused-code detection ✓; Flutter and FastAPI debugged from config ✓ | <span class="status available">Done</span> |
| **M5 Plugins** | Native plugin API with permissions ✓, consent and the Plugins menu ✓, a process per plugin with Node's permission model ✓ | `editor.index` for config and plugins ✓ | <span class="status available">Done</span> |
| **M6 AI** | Claude agent tools ✓, approvals ✓, diff preview ✓, audit log ✓ | Context engine over the index ✓; impact analysis ✓ | <span class="status available">Done</span> |
| **M7 Ecosystem** | Extension compatibility suite, auto-update, signing, presets | Go, Rust, Java adapters | <span class="status progress">Now · toward public beta</span> |

## Now and next

M0–M6 are done. The [downloadable alpha](/docs/start/installation/) is still 0.3.0, from the end of M3; build from source for M4–M6, or wait for the next alpha.

In order:

1. **Next alpha installer** with debugging from config, native plugins and Claude.
2. **Extension compatibility suite** (M7): automated checks for each [compatibility tier](/docs/extensions/vscode-extensions/#compatibility), run against popular Open VSX extensions.
3. **Auto-update and code signing** (M7), so installs stay current and Windows stops warning about the installer.
4. **Workspace config presets** (M7), like the Flutter preset, for more stacks.
5. **Go, Rust and Java** in the project index (M7).

Smaller follow-ups from M6: Claude in your config and plugins (`editor.ai`), long chats that summarize their earlier parts, and hiding Code-OSS's own chat tab.

The detailed plan, with exit criteria for each milestone, lives in
[`docs/PLAN.md`](https://github.com/bhanulabs/vedik/blob/main/docs/PLAN.md).
