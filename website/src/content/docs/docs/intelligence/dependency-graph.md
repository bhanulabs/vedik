---
title: Dependency graph
description: A file's imports and importers as a graph you can walk, the project as folders, and import cycles in red.
sidebar:
  order: 5
  badge:
    text: M4
    variant: note
---

<span class="status available">Dependency graph, import cycles: available</span>
<span class="status planned">Unused-code detection: planned · M4</span>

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
