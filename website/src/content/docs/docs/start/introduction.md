---
title: Introduction
description: What Vedik is, who it's for, and what works today.
sidebar:
  order: 1
---

**Vedik is an open-source, programmable development environment built on Code-OSS**, the MIT-licensed
core of VS Code. It brings together ideas from four editors:

| From | Idea | In Vedik |
|---|---|---|
| **Emacs** | Everything is programmable | Every action is a command; you configure Vedik in TypeScript (`~/.vedik/config.ts`) |
| **Vim** | Composable modal editing | Traditional editing by default, plus a real modal engine when you want speed |
| **JetBrains** | The IDE understands the project | Tree-sitter structure and a persistent project index with Search Everywhere, Find Usages, call and type hierarchy |
| **VS Code** | A huge extension ecosystem | Code-OSS's extension host, with extensions from [Open VSX](https://open-vsx.org) |

For AI, Vedik works with the agent you already use, **Claude Code** or **Codex**, and gives it what
only the editor knows: the project index, what you're looking at, and the debugger.

## Familiar by default

You don't have to learn anything to start. Vedik opens like the editor you already know: tabs,
explorer, `Ctrl+P`, `Ctrl+S`. Power is layered on progressively:

1. **Beginner:** click, type, use the familiar shortcuts.
2. **Power user:** the [leader key](/docs/editing/leader-key/) popup, structural selection, and
   Vim mode.
3. **Advanced:** write commands, keymaps and hooks in [TypeScript](/docs/config/overview/).

## What works today

Vedik is in **early development**: milestones M0–M6 are done, and M7 leads to a public beta. This documentation covers everything planned, and
each page carries a status label:

- <span class="status available">Available</span> works in the current build.
- <span class="status progress">In progress</span> is being built now.
- <span class="status planned">Planned</span> is designed, with a milestone in the [roadmap](/docs/project/roadmap/).

| Feature | Status |
|---|---|
| Code-OSS workbench, terminal, Git, debugger UI | <span class="status available">Available</span> |
| VS Code extensions from Open VSX (incl. Flutter/Dart) | <span class="status available">Available</span> |
| TypeScript config with hot reload and recovery mode | <span class="status available">Available</span> |
| Leader key / which-key popup | <span class="status available">Available</span> |
| Tree-sitter structural selection (Dart, TS, JS, Python) | <span class="status available">Available</span> |
| Vim mode and structural text objects | <span class="status available">Available</span> |
| Jump to the next function, class, block or widget, in any editing mode | <span class="status available">Available</span> |
| Config API: typed `commands`, `editor.text`, `editor.cursor`, `editor.syntax` | <span class="status available">Available</span> |
| Settings page and the Vedik color theme | <span class="status available">Available</span> |
| Project index (files, symbols, imports), Search Everywhere | <span class="status available">Available</span> |
| Find Usages, call and type hierarchy | <span class="status available">Available</span> |
| Dependency graph, import cycles, unused code, refactoring | <span class="status available">Available</span> |
| Vedik debug API, Smart Step Into, debugging from config | <span class="status available">Available</span> |
| Native plugins with permissions | <span class="status available">Available</span> |
| Claude Code and Codex with the project index over MCP; what breaks if… | <span class="status available">Available</span> |
| Compatibility suite, auto-update, code signing | <span class="status planned">Planned · M7</span> |

Next: [Install Vedik](/docs/start/installation/), then take the [ten-minute tour](/docs/start/tour/).
