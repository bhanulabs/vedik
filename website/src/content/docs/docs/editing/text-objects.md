---
title: Structural text objects & motions
description: Select, change and jump by function, class, argument and widget.
sidebar:
  order: 4
  badge:
    text: M2
    variant: note
---

<span class="status planned">Planned · M2</span>

With Vim mode, Tree-sitter gives Vanta **language-independent structural text objects and
motions**. The grammar supplies the structure, so the same keys work in Dart, TypeScript and Python.

| Keys | Meaning |
|---|---|
| `af` / `if` | Around / inside function (in Dart, signature and body together) |
| `ac` / `ic` | Around / inside class |
| `aa` / `ia` | Around / inside argument or parameter |
| `aw` / `iw` in Dart | Around / inside **widget** (a Flutter constructor call) |
| `]f` / `[f` | Next / previous function |
| `]c` / `[c` | Next / previous class |

Combined with operators:

- `daf`: delete the whole function.
- `cia`: change the argument under the cursor.
- `vac`: select the class.
- `yaw` in Dart: copy the widget under the cursor.

Text objects come from versioned Tree-sitter `textobjects` queries per language. Plugins and your
config will be able to add new ones (`editor.motion.register(…)`).

**Flutter extras:** structural *wrap with widget* and *unwrap widget* as operators.
