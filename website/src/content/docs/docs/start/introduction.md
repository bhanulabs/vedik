---
title: Introduction
description: What Vanta is, who it's for, and what works today.
sidebar:
  order: 1
---

**Vanta is an open-source, programmable development environment built on Code-OSS**, the MIT-licensed
core of VS Code. It brings together ideas from four editors:

| From | Idea | In Vanta |
|---|---|---|
| **Emacs** | Everything is programmable | Every action is a command; you configure Vanta in TypeScript (`~/.vanta/config.ts`) |
| **Vim** | Composable modal editing | Traditional editing by default, plus a real modal engine when you want speed |
| **JetBrains** | The IDE understands the project | Tree-sitter structure and a persistent project index with Search Everywhere today; Find Usages and hierarchies next |
| **VS Code** | A huge extension ecosystem | Code-OSS's extension host, with extensions from [Open VSX](https://open-vsx.org) |

On top of that, Vanta is designed to be **AI-native**: Claude works through the same structured
commands you use, with your approval.

## Familiar by default

You don't have to learn anything to start. Vanta opens like the editor you already know: tabs,
explorer, `Ctrl+P`, `Ctrl+S`. Power is layered on progressively:

1. **Beginner:** click, type, use the familiar shortcuts.
2. **Power user:** the [leader key](/docs/editing/leader-key/) popup, structural selection, and
   Vim mode.
3. **Advanced:** write commands, keymaps and hooks in [TypeScript](/docs/config/overview/).

## What works today

Vanta is in **early development** (milestone M2). This documentation covers everything planned, and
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
| Project index (files, symbols, imports), Search Everywhere | <span class="status available">Available</span> |
| Find Usages, call and type hierarchy | <span class="status planned">Planned · M3</span> |
| Vanta debug API, Smart Step Into | <span class="status planned">Planned · M4</span> |
| Native plugin API | <span class="status planned">Planned · M5</span> |
| Claude agent | <span class="status planned">Planned · M6</span> |

Next: [Install Vanta](/docs/start/installation/), then take the [ten-minute tour](/docs/start/tour/).
