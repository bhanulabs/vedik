---
title: Hybrid editing & Vim mode
description: Traditional editing by default; a real modal engine when you want it.
sidebar:
  order: 1
  badge:
    text: M2
    variant: note
---

<span class="status available">Traditional editing: available</span>
<span class="status planned">Vim mode: planned · M2</span>

Vanta starts in **traditional mode**: the editing you know from VS Code, with the same keyboard
shortcuts, mouse behavior and multi-cursor. Nothing to learn.

**Vim mode** is an opt-in modal engine, built into Vanta rather than added as an extension.

## Design

| Mode | Purpose |
|---|---|
| `traditional` | Default. Familiar editor behavior. |
| `normal` | Motions and operators (`w`, `b`, `dd`, `ciw`, `3j`…). <kbd>Space</kbd> is the leader. |
| `insert` | Typing. VS Code keybindings stay active. |
| `visual` / `visual-line` / `visual-block` | Selection modes. |
| `command` | `:w`, `:s/…/…/`, and more. |
| `operator-pending` | After `d`, `c`, `y`… while waiting for a motion or text object. |

- **Composable grammar:** `[count][register][operator][count][motion | text object]`, with
  `.` repeat, registers and macros.
- **No stuck beginners:** a configurable passthrough list (<kbd>Ctrl</kbd>+<kbd>P</kbd>,
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>, …) always reaches the workbench, even in normal mode.
- **Per workspace and per language:** e.g. Vim in code, traditional in Markdown.
- **Fast input path:** because Vanta owns the fork, the modal engine handles keys directly instead
  of intercepting every keystroke the way editor extensions have to. That means no input lag and
  no keybinding conflicts.
- **Programmable:** register your own motions and operators from config.
- **Tested against Vim:** behavior is specified as buffer tests (`hello world` + `ciw goodbye` →
  `goodbye world`).

Mode-specific bindings you put in `keymaps.normal`, `keymaps.visual`, etc. are already accepted by
the [config runtime](/docs/config/keymaps/). They take effect when the modal engine ships.

See [ADR 0004](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0004-modal-input-precedence.md)
for the input-precedence design.
