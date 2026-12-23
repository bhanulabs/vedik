---
title: Keymaps
description: Bind key sequences to commands, with a leader key and per-mode bindings.
sidebar:
  order: 3
---

<span class="status available">Leader bindings: available</span>
<span class="status planned">Mode bindings: active from M2</span>

```ts
export default defineConfig({
	leader: 'space',
	keymaps: {
		leader: {
			'u t': 'user.flutterTest',
			'u r': 'flutter.hotReload',
		},
		normal: {               // Vim normal mode (M2)
			'g d': 'editor.action.revealDefinition',
		},
	},
});
```

## Key syntax

A binding is a space-separated **sequence** of chords:

| Write | Means |
|---|---|
| `f s` | <kbd>f</kbd> then <kbd>s</kbd> |
| `ctrl+k ctrl+s` | <kbd>Ctrl</kbd>+<kbd>K</kbd> then <kbd>Ctrl</kbd>+<kbd>S</kbd> |
| `G` | Shift+G. Unmodified letters are case-sensitive, as in Vim |
| `<leader> w v` | The leader, then <kbd>w</kbd> <kbd>v</kbd> (in mode keymaps) |
| `SPC`, `ESC`, `RET`, `TAB`, `BS` | Aliases for space, escape, enter, tab, backspace |

Modifiers: `ctrl`, `alt` (`option`), `shift`, `meta` (`cmd`, `super`, `win`), combined in any order.

## Sections

| Section | Applies to |
|---|---|
| `leader` | Keys after the leader. Written without `<leader>`: `'f s'`, not `'<leader> f s'` |
| `normal`, `insert`, `visual`, `traditional`, … | That editing mode only. Used by the modal engine from M2 |

## Precedence

Keymaps come in layers: **your config** beats **plugins**, which beat **Vanta defaults**. Within a
layer, the most recent keymap wins. So you can override any default leader binding by binding the
same keys.

Avoid binding a sequence that is also the start of a longer one (say `u` when you also have
`u t`). In the leader popup the longer bindings win, so `u` alone can't be reached. In Vim mode
(M2), such a binding runs after a short timeout if no further key arrives, like Vim's `timeoutlen`.

## The leader key

`leader` sets the leader sequence (default `space`). It is used:

- implicitly by the [which-key popup](/docs/editing/leader-key/), which starts "after the leader", and
- by `<leader>` in mode keymaps, e.g. `normal: { '<leader> x': '…' }`.

The popup itself opens with <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>. You can rebind it in
`keybindings.json` (command `vanta.leader`).
