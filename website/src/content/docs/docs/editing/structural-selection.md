---
title: Structural selection
description: Expand and shrink the selection by syntax node, powered by Tree-sitter.
sidebar:
  order: 3
---

<span class="status available">Available</span> for Dart, TypeScript, TSX, JavaScript and Python.

**Expand selection** grows the selection to the next enclosing piece of code: identifier → call
→ statement → block contents → block → function → class → file. **Shrink** walks back down the
same steps.

| Action | Keys | Leader |
|---|---|---|
| Expand selection | <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> | <kbd>e</kbd> <kbd>e</kbd> |
| Shrink selection | <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> | <kbd>e</kbd> <kbd>s</kbd> |
| Inspect node at cursor | | <kbd>e</kbd> <kbd>i</kbd> |

These are the same keys as VS Code's Smart Select. In supported languages Vanta answers them with
Tree-sitter. In other languages the built-in Smart Select runs as usual.

## What makes it different

- **Inside the brackets first.** For `{ … }`, `( … )`, `[ … ]` and `< … >`, one step selects just the
  contents, trimmed of whitespace. The next step includes the brackets.
- **Whole Dart methods.** In the Dart grammar, a method's signature and body are separate
  siblings. Vanta joins them, so one step selects `Future<User> fetchUser(…) async { … }` as a unit.
- **Multiple cursors.** Every selection expands independently.
- **Predictable shrink.** Shrink retraces the exact steps you expanded through. If you move the
  cursor or edit in between, the history resets.

## How it works

Every open document in a supported language has a Tree-sitter syntax tree in the extension host
process, kept current **incrementally** as you type. Re-parsing after a keystroke takes about a
millisecond, even in large files. See [Architecture](/docs/project/architecture/) and
[ADR 0005](https://github.com/vanta-editor/vanta/blob/main/docs/adr/0005-tree-sitter-integration.md).
