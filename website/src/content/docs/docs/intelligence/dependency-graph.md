---
title: Dependency graph & unused code
description: A file's imports and importers as a graph you can walk, the project as folders, import cycles in red, and code nothing uses.
sidebar:
  order: 5
  badge:
    text: M4
    variant: note
---

<span class="status available">Dependency graph, import cycles, unused code: available</span>

**Vedik: Show Dependency Graph** (leader <kbd>s</kbd> <kbd>d</kbd>, or **Show Dependency Graph**
on a file in the Explorer) opens the [project index](/docs/intelligence/project-index/)'s import
graph beside your editor.

## A file's neighbourhood

The current file is in the middle, the files that import it on the left, and the files it
imports on the right. **Importers** and **Imports** choose how many steps out to go (up to 3).

- **Click** a file to centre the graph on it, and walk the project that way.
- **Double-click** a file to open it.
- **Follow editor** (on by default) recentres the graph on whichever file you switch to.
- Drag to pan, scroll to zoom; hovering a file highlights its edges.

Imports are resolved the way the index resolves them: Dart `package:` URIs and `part` files,
TypeScript paths and workspace packages, Python packages. Imports of libraries (pub packages,
`node_modules`, site-packages) aren't drawn: the graph is your code.

## Folders

**Folders** (leader <kbd>s</kbd> <kbd>D</kbd>) shows the whole project as folders: an arrow from
`lib/ui` to `lib/data` means a file in `lib/ui` imports one in `lib/data`. Folders are laid out
left to right in import order, so an arrow pointing left stands out. **Depth** sets how many path
segments make a folder. Click a folder to pick one of its files and switch to its neighbourhood.

## Import cycles

Files that import each other, directly or through others, are drawn with red borders and
dashed red arrows, even when the rest of the cycle is off screen. The toolbar counts the
project's cycles; click the count to list them and jump to one.

## Unused code

**Vedik: Find Unused Code** (leader <kbd>r</kbd> <kbd>u</kbd>) opens the **Unused Code** view in
the Explorer with two lists:

- **Files nothing imports**: source files no project file imports.
- **Declarations nothing uses**: top-level classes, functions, constants… whose name no other
  file mentions and that their own file only declares.

Each item opens its place; **Safe Delete** (the trash icon) deletes it through
[Safe Delete](/docs/intelligence/refactoring/#safe-delete), and **Ignore** (the eye) leaves it out
from now on by adding it to `vedik.unused.ignore` in the workspace settings.

It's a quick pass over the index (imports, and which names occur in which files), not a type
check, so the view says *possibly* unused. It leans towards leaving things out rather than
listing code something loads by itself:

- **Entry points aren't "unused files":** tests (`test/`, `*_test.dart`, `*.test.ts`,
  `test_*.py`…), `lib/main.dart`, `bin/` and `tool/`, a Dart package's `lib/<name>.dart`,
  `index`/`main`/`app` files, `*.config.ts`, `.d.ts`, files package.json names (`main`,
  `exports`, `bin`…), file-routed folders (`pages/`, `app/`, `routes/`), `__init__.py`,
  `__main__.py`, `manage.py`, migrations… Add your own with `vedik.unused.entryPoints`.
- **Generated files** are never listed, and a generated part (`user.g.dart`) doesn't count as
  using the file it belongs to.
- **Declarations** aren't listed when decorated or annotated (`@app.get`, `@riverpod`: a
  framework calls them), when named by convention (`main`, `GET`, `getServerSideProps`), for
  `export default`, or when public in a file nothing imports (whoever loads the file uses them).
  Dart extensions, and members of classes, aren't checked.

```jsonc
// .vscode/settings.json
"vedik.unused.entryPoints": ["tools/**", "lib/firebase_options.dart"],
"vedik.unused.ignore": ["lib/legacy/**", "lib/theme.dart#darkTheme"]
```
