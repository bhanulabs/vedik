---
title: Settings page
description: The choices most people make, without writing config.ts.
sidebar:
  order: 0
---

<span class="status available">Available</span>

**Vedik: Settings** (<kbd>SPC</kbd> <kbd>v</kbd> <kbd>s</kbd>, or the command palette) is one page for the choices most people make. You don't need a config file for any of them:

- **Editing:** traditional or Vim, the leader key, the system clipboard, and whether Vim handles Ctrl keys.
- **Appearance:** color theme (it previews as you pick), editor font, size, line height, ligatures and the minimap.
- **Navigation:** which key means which kind in Vim mode: `]f` / `[f` to jump, `af` / `if` to select. Type a key to change it. Swaps work, and **Reset to defaults** undoes everything.
- **Languages:** what's installed and what this workspace uses, the Flutter, Python and Node.js presets, and **Install language support**.
- **Configuration:** whether `config.ts` loaded, with buttons to open, reload or see the log.

## Where changes go

Changes apply right away and are saved to your **user** `settings.json`. They use ordinary settings, so they sync and can be edited by hand:

| On the page | Setting |
|---|---|
| Traditional / Vim | `vedik.vim.enabled` |
| Leader key | `vedik.leader` |
| Navigation keys | `vedik.syntax.keys` (only what differs from the defaults, e.g. `{ "f": null, "m": "function" }`) |
| Color theme, fonts, minimap | `workbench.colorTheme`, `editor.fontFamily`, `editor.fontSize`, `editor.lineHeight`, `editor.fontLigatures`, `editor.minimap.enabled` |
| Flutter, Python and Node.js presets | `vedik.flutter.preset`, `vedik.python.preset`, `vedik.node.preset` (`auto` or `off`) |

## config.ts wins

`leader` and `syntax.keys` can also be set in `~/.vedik/config.ts`. When both set something, **config.ts wins**. The page never edits config.ts; instead it marks those values <code>config.ts</code> and disables them there. Remove the line from config.ts and the page's value applies again, without a restart.

The order, lowest to highest:

1. Vedik's defaults
2. Settings (this page, or `settings.json`)
3. `config.ts`

Navigation keys merge key by key, so config.ts can change one key and leave the rest to the page.

A **workspace** setting (in `.vscode/settings.json`) overrides your user settings. The page marks such values "workspace overrides", since a change there only applies to other workspaces.
