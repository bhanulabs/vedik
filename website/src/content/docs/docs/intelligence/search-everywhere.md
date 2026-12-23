---
title: Search Everywhere
description: One shortcut to find files, classes, symbols, commands and recent locations.
sidebar:
  order: 2
  badge:
    text: M2
    variant: note
---

<span class="status planned">Planned · M2</span>

One search box for everything, inspired by JetBrains' *Search Everywhere*:

| Category | Example: typing `UserRepo` |
|---|---|
| Classes | `UserRepository` in `lib/features/users/data/user_repository.dart` |
| Symbols | `userRepositoryProvider`, `fetchUser` |
| Files | `user_repository.dart`, `user_repository_test.dart` |
| Commands | Vanta, workbench and extension commands |
| Recent | Files and locations you visited |

- You don't need to know where something lives: typing the name of a class finds it.
- Results are grouped by category and ranked by match quality, recency and proximity to the
  file you're in.
- CamelCase and snake_case matching: `uR` finds `UserRepository`, `u_r` finds `user_repository`.
- Powered by the [project index](/docs/intelligence/project-index/): instant even in large
  monorepos, and it works before the semantic pass finishes.

Planned bindings: double <kbd>Shift</kbd> (JetBrains-style, optional), and leader <kbd>SPC</kbd>
<kbd>SPC</kbd> in Vim mode (today that opens the command palette).

Until then, <kbd>Ctrl</kbd>+<kbd>P</kbd> (files) and <kbd>Ctrl</kbd>+<kbd>T</kbd> (workspace
symbols from language servers) work as in VS Code.
