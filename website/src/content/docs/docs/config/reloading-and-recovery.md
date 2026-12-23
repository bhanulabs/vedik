---
title: Reloading & recovery
description: Hot reload on save, and what happens when your config is broken.
sidebar:
  order: 6
---

<span class="status available">Available</span>

## Hot reload

Saving any `.ts`, `.js`, `.mts` or `.json` file in `~/.vanta` (or under `~/.vanta/lib/`) reloads
your config, usually in well under a second. On reload Vanta:

1. Removes everything the previous config registered: commands, keymaps, hooks, and the leader.
2. Stops the old config process.
3. Bundles your config again and starts a fresh process.
4. Registers the new commands, keymaps and hooks.

You can also run **Vanta: Reload Config** (leader <kbd>v</kbd> <kbd>r</kbd>).

## Recovery mode

**A broken config never breaks the editor.** If your config fails, Vanta keeps running on its
defaults and tells you where the problem is.

| Problem | What you see |
|---|---|
| Syntax or import error | Error in the **Problems** panel at the exact line; red ⚙ status item |
| Error while loading (e.g. `undefined.call()` at top level) | Stack trace mapped back to your `.ts` line; diagnostic on that line |
| Invalid shape (bad command id, missing `title`, unknown hook) | A list of every problem, in one message |
| Config takes more than 10 s to load | Load is abandoned; defaults stay active |
| Config process crashes later | Its commands and bindings are removed; defaults stay active |

The notification offers **Open config** and **Show log**. Fix the file and save: Vanta reloads
and the status item returns to normal.

## Status bar

| Item | Meaning |
|---|---|
| ⚙ **Vanta** | Config loaded, or no config yet. Click to open or create it |
| ↻ **Vanta** | Loading |
| ⛔ **Vanta config** (red) | Recovery mode. Click for the log |
