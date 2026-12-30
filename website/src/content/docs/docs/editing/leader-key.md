---
title: Leader key & which-key
description: Reach any command with short, mnemonic key sequences.
sidebar:
  order: 2
---

<span class="status available">Available</span>

A **leader key** starts a short sequence of mnemonic keys: <kbd>f</kbd> <kbd>s</kbd> for
*file → save*, <kbd>w</kbd> <kbd>v</kbd> for *window → vertical split*. The **which-key popup**
shows what each next key does, so you discover bindings instead of memorizing them.

## Opening the popup

| Mode | How |
|---|---|
| Traditional editing (today) | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>, or **Vedik: Leader Key (Which-Key)** |
| [Vim mode](/docs/editing/hybrid-editing/) (normal and visual) | <kbd>Space</kbd> |

Type the next key, or pick an entry with the arrow keys and <kbd>Enter</kbd>. Entries starting
with `+` are groups that open more keys. <kbd>Esc</kbd> closes the popup. If you type a key with
no binding, the status bar shows `Vedik: no binding for …` and the popup closes.

## Default bindings

| Keys | Action |
|---|---|
| <kbd>SPC</kbd> | [Search Everywhere](/docs/intelligence/search-everywhere/) |
| <kbd>:</kbd> | Command palette |
| <kbd>f</kbd> <kbd>f</kbd> | Find file (project index) |
| <kbd>f</kbd> <kbd>F</kbd> | Quick open (workbench) |
| <kbd>f</kbd> <kbd>s</kbd> / <kbd>f</kbd> <kbd>S</kbd> | Save / save all |
| <kbd>f</kbd> <kbd>r</kbd> | Recent |
| <kbd>f</kbd> <kbd>n</kbd> | New file |
| <kbd>f</kbd> <kbd>g</kbd> | Go to generated file or source (`user.dart` ↔ `user.g.dart`) |
| <kbd>b</kbd> <kbd>b</kbd> | Switch buffer (open editors) |
| <kbd>b</kbd> <kbd>d</kbd> | Close buffer |
| <kbd>b</kbd> <kbd>n</kbd> / <kbd>b</kbd> <kbd>p</kbd> | Next / previous buffer |
| <kbd>w</kbd> <kbd>v</kbd> / <kbd>w</kbd> <kbd>s</kbd> | Split right / down |
| <kbd>w</kbd> <kbd>w</kbd> | Other window |
| <kbd>w</kbd> <kbd>d</kbd> | Close window (editor group) |
| <kbd>s</kbd> <kbd>s</kbd> | Search project |
| <kbd>s</kbd> <kbd>S</kbd> | Go to symbol in file |
| <kbd>s</kbd> <kbd>e</kbd> | Search Everywhere |
| <kbd>s</kbd> <kbd>y</kbd> | Go to symbol in project |
| <kbd>s</kbd> <kbd>u</kbd> | Find Usages |
| <kbd>s</kbd> <kbd>c</kbd> | Call Hierarchy |
| <kbd>s</kbd> <kbd>t</kbd> | Type Hierarchy |
| <kbd>s</kbd> <kbd>d</kbd> / <kbd>s</kbd> <kbd>D</kbd> | [Dependency graph](/docs/intelligence/dependency-graph/) of the file / of the project's folders |
| <kbd>g</kbd> <kbd>s</kbd> | Git (Source Control view) |
| <kbd>r</kbd> <kbd>r</kbd> | [Refactor This…](/docs/intelligence/refactoring/): every refactoring at the cursor |
| <kbd>r</kbd> <kbd>n</kbd> | Rename |
| <kbd>r</kbd> <kbd>d</kbd> / <kbd>r</kbd> <kbd>D</kbd> | [Safe Delete](/docs/intelligence/refactoring/#safe-delete) the declaration / the file |
| <kbd>r</kbd> <kbd>a</kbd> | Quick fix |
| <kbd>r</kbd> <kbd>u</kbd> | [Find unused code](/docs/intelligence/dependency-graph/#unused-code) |
| <kbd>d</kbd> <kbd>d</kbd> | Start debugging: pick a configuration ([config.ts](/docs/config/overview/#debug-configurations) or launch.json) |
| <kbd>d</kbd> <kbd>D</kbd> | Start debugging the selected configuration (<kbd>F5</kbd>) |
| <kbd>d</kbd> <kbd>b</kbd> / <kbd>d</kbd> <kbd>B</kbd> | Toggle breakpoint / remove all breakpoints |
| <kbd>d</kbd> <kbd>c</kbd> | Continue |
| <kbd>d</kbd> <kbd>n</kbd> / <kbd>d</kbd> <kbd>i</kbd> / <kbd>d</kbd> <kbd>o</kbd> | Step over / into / out |
| <kbd>d</kbd> <kbd>f</kbd> | [Go from the frame](/docs/debugging/overview/#from-a-frame-to-the-code-around-it): its function's usages, callers, implementations, tests |
| <kbd>d</kbd> <kbd>s</kbd> | [Smart Step Into](/docs/config/editor-api/#smart-step-into): pick which call on the line to step into |
| <kbd>d</kbd> <kbd>r</kbd> / <kbd>d</kbd> <kbd>q</kbd> | Restart / stop |
| <kbd>d</kbd> <kbd>e</kbd> | Evaluate the selection in the Debug Console |
| <kbd>d</kbd> <kbd>v</kbd> | Run and Debug view |
| <kbd>t</kbd> <kbd>t</kbd> | Toggle terminal |
| <kbd>e</kbd> <kbd>e</kbd> / <kbd>e</kbd> <kbd>s</kbd> | Expand / shrink selection (syntax) |
| <kbd>e</kbd> <kbd>i</kbd> | Inspect syntax node at cursor |
| <kbd>e</kbd> <kbd>f</kbd> / <kbd>e</kbd> <kbd>F</kbd> | [Next / previous function](/docs/editing/text-objects/#jumping-in-traditional-mode) |
| <kbd>e</kbd> <kbd>c</kbd> / <kbd>e</kbd> <kbd>C</kbd> | Next / previous class |
| <kbd>e</kbd> <kbd>a</kbd> / <kbd>e</kbd> <kbd>A</kbd> | Next / previous parameter or argument |
| <kbd>e</kbd> <kbd>k</kbd> / <kbd>e</kbd> <kbd>K</kbd> | Next / previous block |
| <kbd>e</kbd> <kbd>v</kbd> / <kbd>e</kbd> <kbd>V</kbd> | Next / previous variable |
| <kbd>e</kbd> <kbd>l</kbd> / <kbd>e</kbd> <kbd>L</kbd> | Next / previous loop |
| <kbd>e</kbd> <kbd>x</kbd> / <kbd>e</kbd> <kbd>X</kbd> | Next / previous Flutter widget |
| <kbd>v</kbd> <kbd>s</kbd> | [Settings](/docs/config/settings/) |
| <kbd>v</kbd> <kbd>c</kbd> | Open config |
| <kbd>v</kbd> <kbd>r</kbd> | Reload config |
| <kbd>v</kbd> <kbd>l</kbd> | Show config log |
| <kbd>v</kbd> <kbd>p</kbd> | [Plugins](/docs/extensions/native-plugins/#the-plugins-menu) |
| <kbd>v</kbd> <kbd>k</kbd> | List Vedik commands |
| <kbd>v</kbd> <kbd>v</kbd> | Toggle Vim mode |
| <kbd>v</kbd> <kbd>i</kbd> | Project index status |
| <kbd>a</kbd> <kbd>a</kbd> | Open your [AI agent](/docs/ai/agents/) (Claude Code or Codex) |
| <kbd>a</kbd> <kbd>w</kbd> | Ask the agent: what breaks if I change this? |
| <kbd>a</kbd> <kbd>s</kbd> | Add the selection to the agent's conversation |
| <kbd>a</kbd> <kbd>n</kbd> / <kbd>a</kbd> <kbd>c</kbd> / <kbd>a</kbd> <kbd>l</kbd> | New conversation / choose the agent / log of its calls to Vedik |

<kbd>m</kbd> belongs to the **workspace preset** of the file you're in:

| In a file of a… | <kbd>m</kbd> opens | See |
|---|---|---|
| Flutter project | **+flutter**: run, hot reload, devices, tests, build_runner, pub, widget refactors | [Flutter & Dart](/docs/languages/flutter-dart/#the-flutter-preset) |
| Python project | **+python**: debug the FastAPI app or the file, routes, pytest, Ruff, uv | [Python](/docs/languages/python/#the-python-preset) |
| Node.js project | **+node**: dev server, debugging in the browser, scripts, type-check, packages | [TypeScript & JavaScript](/docs/languages/typescript-javascript/#the-nodejs-preset) |

In a workspace with several kinds of project (a Flutter app, its FastAPI backend, a React admin), the
deepest project folder containing the active file decides. Files outside every project, such as a
README at the top, have no <kbd>m</kbd> group. Your own `m …` bindings in config apply in every
project.

Keys are case-sensitive: <kbd>f</kbd> <kbd>S</kbd> (Shift+S) is different from <kbd>f</kbd> <kbd>s</kbd>.

## Changing the leader

The leader is <kbd>SPC</kbd> in Vim mode. Change it on the [settings page](/docs/config/settings/) (`vedik.leader`), or with `leader` in config.ts, which wins. In traditional editing, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> opens the popup.

## Adding your own

Add bindings under `keymaps.leader` in your [config](/docs/config/keymaps/). Your bindings take
precedence over the defaults, and any command id works: Vedik commands, built-in workbench
commands, and commands from extensions.

```ts
keymaps: {
	leader: {
		'u r': 'flutter.hotReload',        // from the Flutter extension
		'f s': 'workbench.action.files.saveAll', // override a default
	},
},
```

## Context-aware bindings

The popup passes the active editor's language to the keymap engine (`languageId:dart`,
`languageId:python`, …), and the engine supports `when` conditions. So keymaps can be limited
to where they apply, such as Flutter bindings only in Dart files. Setting `when` from `config.ts`
and from [plugins](/docs/extensions/native-plugins/) is <span class="status planned">Planned</span>.
