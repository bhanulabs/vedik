---
title: Keybindings
description: Every keybinding Vedik adds.
sidebar:
  order: 1
---

Vedik keeps **all standard VS Code keybindings**. These are the ones it adds.

## Global

| Keys | Command | When |
|---|---|---|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> | Leader key popup (`vedik.leader`) | Always |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>P</kbd> | [Search Everywhere](/docs/intelligence/search-everywhere/) | Always |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> | Go to symbol in project | Always |
| <kbd>Alt</kbd>+<kbd>F7</kbd> | [Find Usages](/docs/intelligence/find-usages-and-hierarchies/) | Editor focused |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | [Refactor This…](/docs/intelligence/refactoring/) | Editor focused |
| <kbd>Alt</kbd>+<kbd>Delete</kbd> | [Safe Delete](/docs/intelligence/refactoring/#safe-delete) | Editor focused |
| <kbd>Shift</kbd>+<kbd>F7</kbd> | [Smart Step Into](/docs/config/editor-api/#smart-step-into) | Debugger paused |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd> | [Call Hierarchy](/docs/intelligence/find-usages-and-hierarchies/#call-hierarchy) | Editor focused |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>PageDown</kbd> / <kbd>PageUp</kbd> | [Next / previous function](/docs/editing/text-objects/#jumping-in-traditional-mode) | Editor focused, language supported by Tree-sitter |
| <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> | Expand selection (syntax) | Editor focused, language supported by Tree-sitter |
| <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> | Shrink selection (syntax) | Editor focused, language supported by Tree-sitter |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> | Hello from Vedik (installation check) | Always |

On macOS: <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd> for the leader and the search keys, and
<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Cmd</kbd>+<kbd>→</kbd> / <kbd>←</kbd> for expand and shrink.

In languages without a Tree-sitter grammar, <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> / <kbd>←</kbd>
keep their usual VS Code meaning (Smart Select).

## Vim mode

With [Vim mode](/docs/editing/hybrid-editing/) on, Vim's keys apply in normal and visual mode,
<kbd>Space</kbd> opens the leader popup, and <kbd>Esc</kbd> leaves insert mode. The full list,
including Vedik's additions (`gd`, `gr` Find Usages, `K`, `gcc`, folds), is on the Vim mode page.

## Leader sequences

See the full table on [Leader key & which-key](/docs/editing/leader-key/#default-bindings).

## Changing keybindings

- Workbench shortcuts: **Preferences: Open Keyboard Shortcuts**, or `keybindings.json`, as in VS Code.
- Leader and mode bindings: [`keymaps` in your config](/docs/config/keymaps/).
