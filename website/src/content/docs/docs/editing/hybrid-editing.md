---
title: Hybrid editing & Vim mode
description: Traditional editing by default; a real Vim engine when you want it.
sidebar:
  order: 1
---

<span class="status available">Traditional editing: available</span>
<span class="status available">Vim mode: available</span>

Vedik starts in **traditional mode**: the editing you know from VS Code, with the same keyboard
shortcuts, mouse behavior and multi-cursor. Nothing to learn.

**Vim mode** is an opt-in modal engine built into Vedik, not an extension you install.

## Turning it on

Any of these works:

- **Vedik: Toggle Vim Mode** in the command palette
- Leader <kbd>v</kbd> <kbd>v</kbd>
- The setting `"vedik.vim.enabled": true`

The status bar then shows `-- NORMAL --`, `-- INSERT --`, `-- VISUAL --` or `-- VISUAL LINE --`,
plus any pending keys and the command line. Click it to turn Vim mode off. The cursor is a block in
normal and visual mode and a line in insert mode.

:::caution[Other Vim extensions]
Only one extension can handle typing. Disable VSCodeVim or similar before turning on Vedik's Vim
mode. Vedik tells you if another extension already has it.
:::

## What's supported

| Area | Keys |
|---|---|
| **Modes** | normal, insert, visual (`v`), visual line (`V`), command line (`:`), search (`/`, `?`) |
| **Motions** | `h j k l` `w W b B e E ge gE` `0 ^ $ g_ \|` `gg G` `f F t T ; ,` `%` `{ }` `H M L` `+ - _ <CR>` `n N * #` |
| **Structural motions** | `]f [f` (function), `]c [c` (class), `]a [a` (parameter), `]k [k` (block), `]v [v` (variable), `]i [i` (conditional), `]l [l` (loop), `]/ [/` (comment) |
| **Operators** | `d c y > <` `gu gU g~`, with counts (`d3w`, `2dd`) and doubled forms (`dd`, `cc`, `>>`, `gUU`) |
| **Text objects** | `iw aw iW aW` `ip ap` `i( a( ib` `i{ a{ iB` `i[ a[` `i< a<` `i" a"` `i' a'` `` i` a` `` |
| **Structural text objects** | `if af` (function), `ic ac` (class), `ia aa` (parameter), `ik ak` (block), `iv av` (variable), `ii ai` (conditional), `il al` (loop), `a/` (comment), from [Tree-sitter queries](/docs/editing/text-objects/) you can extend |
| **Editing** | `x X D C s S Y` `p P gp gP` `J gJ` `r` `~` `i a I A o O gi` `Ctrl+A` / `Ctrl+X` |
| **Visual** | operators on the selection, `o` to swap ends, `p` to replace, `r`, `J`, `u`/`U`/`~`, `I`/`A`, `gv` |
| **Repeat & undo** | `.` (with a new count, e.g. `3.`), `u`, `Ctrl+R` (through the editor's undo stack) |
| **Registers** | `"a`–`"z` (uppercase appends), `"0` yank, `"1`–`"9` deletes, `"-`, `"_` black hole, `"+` / `"*` clipboard |
| **Macros** | `qa … q`, `@a`, `@@`, counts (`5@a`), `@:` repeats the last `:` command |
| **Scrolling** | `Ctrl+D Ctrl+U Ctrl+F Ctrl+B Ctrl+E Ctrl+Y`, `zz zt zb` |
| **Ex commands** | `:w :q :q! :wq :x :wa :qa :sp :vs :noh`, `:{n}`, `:{range}d`, `:{range}y`, `:{range}>` / `<`, `:{range}j`, `:s///` with `g` and `i` flags, `:&` and `&` |

Ranges: `%`, `.`, `$`, `'<,'>` (the visual selection), numbers, and offsets like `.,.+3`.
Patterns in `/` and `:s` are **JavaScript regular expressions** (`\d`, `(…)`, `\b`), not Vim's
dialect. Search is case-insensitive unless the pattern has an uppercase letter (smartcase).
Replacements accept `&`, `\0`–`\9` and `\n`.

## Vedik bindings in Vim mode

These sit on top of Vim's keys. Your `keymaps.normal` and `keymaps.visual` override them.

| Keys | Action |
|---|---|
| <kbd>Space</kbd> | [Leader popup](/docs/editing/leader-key/) |
| `gd` / `gD` / `gy` / `gI` | Go to definition / declaration / type definition / implementation |
| `gr` / `gR` | [Find Usages](/docs/intelligence/find-usages-and-hierarchies/) / Peek references |
| `K`, `gh` | Hover |
| `gcc` (normal), `gc` (visual) | Toggle line comment |
| `gt` / `gT` | Next / previous editor tab |
| `za zc zo zM zR` | Folding |
| `]d` / `[d` | Next / previous problem |
| `Ctrl+O` / `Ctrl+I` | Navigate back / forward |

## Never stuck

- <kbd>Ctrl</kbd>+<kbd>P</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>, <kbd>Ctrl</kbd>+<kbd>C</kbd>,
  <kbd>Ctrl</kbd>+<kbd>V</kbd> and the other workbench shortcuts keep working in every mode.
- In insert mode all your normal keybindings, completions and snippets work: Vedik only takes
  <kbd>Esc</kbd>. If a completion list or a snippet is active, <kbd>Esc</kbd> closes it first.
- If Vim's Ctrl keys get in your way, set `"vedik.vim.useCtrlKeys": false`.

## Settings

| Setting | Default | |
|---|---|---|
| `vedik.vim.enabled` | `false` | Vim mode on or off |
| `vedik.vim.useSystemClipboard` | `true` | Yanks, deletes and pastes use the system clipboard (like `clipboard=unnamedplus`). Off: only `"+` / `"*` use it |
| `vedik.vim.useCtrlKeys` | `true` | Vim handles `Ctrl+R/D/U/E/Y/F/B/A/X/O/I` in normal and visual mode |

## Not yet supported

Visual block mode (`Ctrl+V`), marks (`m`, `` ` ``, `'`), replace mode (`R`), `gq` and `=`,
`Ctrl+O` in insert mode, search highlighting, operators with a search motion (`d/foo`), and
turning Vim on per language or per workspace. These are tracked for upcoming releases.

## How it works

The engine (`@vedik/modal-engine`) is a headless TypeScript library: given the text, the
selections and a key, it returns one edit, the new selections and the mode. Every change is a
single undo step. Its behavior is specified by about 200 buffer tests (`hello |world` + `ciwthere<Esc>` →
`hello ther|e`), and it runs against real documents in an end-to-end suite.

Today keys reach the engine through the editor's `type` command and mode-scoped keybindings, the
same route Vim extensions use. A direct path in Vedik's input layer
([ADR 0004](https://github.com/bhanulabs/vedik/blob/main/docs/adr/0004-modal-input-precedence.md))
is planned as an optimization.
