---
title: Search Everywhere
description: One shortcut to find files, classes, symbols, commands and recent files.
sidebar:
  order: 2
  badge:
    text: New
    variant: success
---

<span class="status available">Available · M2</span>

One search box for everything, inspired by JetBrains' *Search Everywhere*:

| Category | Example: typing `UserRepo` |
|---|---|
| Files | `user_repository.dart`, `user_repository_test.dart` |
| Symbols | `UserRepository` class, `UserRepository.fetchUser`, `userRepositoryProvider` |
| Commands | Vanta commands, plus a shortcut to search every workbench command |
| Recent | With an empty query: the files you visited in this workspace |

- **You don't need to know where something lives.** Type a class name and it's found, whichever
  folder or package it's in.
- **Fuzzy, word-aware matching.** `uR` and `ur` find `UserRepository`, `f_u` finds `fetch_user`,
  `cdc` finds `createDecorationsCollection`. Word starts, camelCase humps and consecutive runs
  rank highest. Exact names and prefixes come first.
- **Qualified queries.** `Repo.fetch` finds members named like `fetch` inside a container named
  like `Repo`, e.g. `UserRepository.fetchUser`.
- **Sensible ranking.** Types (classes, interfaces, enums, mixins) rank above members; file names
  count more than directories; generated code (`*.g.dart`, `*.freezed.dart`…) ranks last.
- **Fast.** Results come from the [project index](/docs/intelligence/project-index/). On a
  15,000-file repository (the VS Code sources) a query takes 20–60 ms.
- Works while indexing: files appear within a second or two of opening a folder, and symbols as
  each file is parsed. The title shows how much is left.

## Opening it

| Action | Default |
|---|---|
| Search Everywhere | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>P</kbd> · leader <kbd>SPC</kbd> <kbd>SPC</kbd> · leader <kbd>s</kbd> <kbd>e</kbd> |
| Go to File (index) | leader <kbd>f</kbd> <kbd>f</kbd> |
| Go to Symbol in Project | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> · leader <kbd>s</kbd> <kbd>y</kbd> |

The command palette moved from leader <kbd>SPC</kbd> <kbd>SPC</kbd> to leader <kbd>:</kbd>.
The workbench's own Quick Open is still on <kbd>Ctrl</kbd>+<kbd>P</kbd> and leader <kbd>f</kbd>
<kbd>F</kbd>.

## Narrowing the search

Start the query with a prefix, or use the buttons in the title bar:

| Prefix | Searches |
|---|---|
| `/` | Files only |
| `#` | Symbols only |
| `>` | Commands only |

At the bottom of the list, **Find "…" in files** runs a full-text search for the query, and
**Search all workbench commands** opens the command palette with it.

## From config

`vanta.search.everywhere` takes `{ scope?: 'all' | 'files' | 'symbols' | 'commands', query?: string }`:

```ts
// ~/.vanta/config.ts
export default defineConfig({
  commands: {
    'user.findWidget': {
      title: 'Find a widget',
      run: (editor) => editor.commands.execute('vanta.search.everywhere', { scope: 'symbols', query: 'Widget' }),
    },
  },
  keymaps: {
    leader: { 'u w': 'user.findWidget' },
  },
});
```

## Not yet

- Ranking by recency and by proximity to the open file.
- Workbench and extension commands listed inline. Today the last item hands the query to the
  command palette.
- Double <kbd>Shift</kbd> as an optional, JetBrains-style binding.
- Symbols from languages without a Tree-sitter grammar in Vanta. Use <kbd>Ctrl</kbd>+<kbd>T</kbd>
  (language-server workspace symbols) for those.
