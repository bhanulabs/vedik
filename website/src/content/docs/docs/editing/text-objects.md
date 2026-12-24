---
title: Structural text objects & motions
description: Select, change and jump by function, class, argument and Flutter widget, in any supported language.
sidebar:
  order: 4
---

<span class="status available">Available</span> for Dart, TypeScript, TSX, JavaScript and Python.
Text objects need [Vim mode](/docs/editing/hybrid-editing/). Jumping by structure works in both modes:
see [traditional mode](#jumping-in-traditional-mode).

Tree-sitter gives Vanta **structural text objects and motions that work the same way in every
language**. The grammar supplies the structure, so `daf` deletes a function whether it's a Dart
method, a TypeScript arrow function or a decorated Python `def`.

| Keys | Meaning |
|---|---|
| `af` / `if` | Around / inside function |
| `ac` / `ic` | Around / inside class (also mixins, enums, extensions, interfaces) |
| `aa` / `ia` | Around / inside argument or parameter |
| `]f` / `[f` | Next / previous function |
| `]c` / `[c` | Next / previous class |
| `]a` / `[a` | Next / previous argument |
| `ax` / `ix` | Around / inside **Flutter widget** (Dart) |
| `]x` / `[x` | Next / previous widget (Dart) |

Combine them with any operator or with visual mode:

- `daf`: delete the whole function.
- `cif`: rewrite a function's body.
- `cia`: change the argument under the cursor.
- `daa`: delete an argument and its comma.
- `vac`: select the class.
- `2]f`: jump two functions ahead.
- `dax`: delete a widget from a `children` list, line and comma included.
- `cix`: replace the widget under the cursor (`Text('add')` → `Icon(Icons.add)`).
- `yax` … `p`: copy a widget into another list.

**Which functions are jump targets.** `]f` and `[f` stop at declared functions and methods, and at
anonymous functions that are given a name: `const f = () => …`, a class field, an object key,
`obj.f = …`, Dart `final f = () {}`, Python `f = lambda: …`. They land where that line starts.
Callbacks passed to a call, like `.map((i) => i + 1)`, `onPressed: () {…}` or `key=lambda x: x`,
are skipped: `af` still selects them, but they aren't places to jump to.

## Jumping in traditional mode

Without Vim mode, the same jumps are commands:

| Keys | Command |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>PageDown</kbd> / <kbd>PageUp</kbd> | **Go to Next / Previous Function** |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>f</kbd> / <kbd>e</kbd> <kbd>F</kbd> | Next / previous function (leader) |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>c</kbd> / <kbd>e</kbd> <kbd>C</kbd> | Next / previous class |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>a</kbd> / <kbd>e</kbd> <kbd>A</kbd> | Next / previous argument |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>x</kbd> / <kbd>e</kbd> <kbd>X</kbd> | Next / previous Flutter widget |

On macOS: <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd>. Every cursor moves to the start of its
declaration: decorators and `export` included. **Select to Next / Previous Function** (command
palette) extends the selection instead. When there is nothing further, the status bar says so.

## What counts as what

| | Function | Class | Argument lists |
|---|---|---|---|
| **Dart** | methods, functions, getters/setters, constructors, closures (signature and body together) | `class`, `mixin`, `enum`, `extension` | call arguments, parameters (including `{named}`), type arguments |
| **TypeScript / JavaScript** | functions, methods, arrow functions, function expressions, generators | classes, interfaces, enums | call arguments, parameters, type arguments and parameters, array and object elements |
| **Python** | `def` (with decorators), `lambda` | `class` (with decorators) | call arguments, parameters |

## Details

- **Whole lines when it makes sense.** If a function or class sits on its own lines, `af`/`ac`
  act on whole lines, so `daf` leaves no blank remains. `if` on a body in braces (or an indented
  Python block) takes the lines between the braces, and `cif` puts you on a fresh, indented line.
- **Arrow bodies.** `if` on `x => x + 1` (or Dart's `=> expr;`) selects just the expression.
- **Exports and decorators.** `af` includes `export` in TypeScript and decorators in Python.
- **Separators.** `aa` takes the argument plus the following comma and space, or the preceding
  comma for the last argument, so the list stays valid.

## Flutter widgets

`x` is the widget object (`w` is Vim's word). A widget is a constructor call: `Padding(…)`,
`const Text('Hi')`, `ListView.builder(…)`, `material.Text(…)`.

- **The widget you mean.** Only calls that take a widget (`child:`, `children:`, `builder:`…) or
  sit where a widget goes (`child:`, `body:`, `title:`, a `children: […]` list, `return`, `=>`)
  count. With the cursor inside `padding: const EdgeInsets.all(8)`, `cix` changes the enclosing
  `Padding`, not the `EdgeInsets`. Outside a widget tree, the innermost constructor call is used.
- **`ix`** is the widget expression itself. **`ax`** adds the trailing comma, and takes whole
  lines when the widget is alone on them, so `dax` in a `children` list leaves no gap.
- **`]x` / `[x`** visit every widget in document order (outer before inner).
- Without Vim, **Vanta: Flutter: Select Widget** (<kbd>SPC</kbd> <kbd>m</kbd> <kbd>w</kbd>
  <kbd>v</kbd>) selects the same widget; run it again to grow to the enclosing widget. The
  [wrap/unwrap/move widget](/docs/languages/flutter-dart/#the-flutter-preset) actions act on this
  widget too, wherever the cursor is inside it.

## Coming next

- Custom objects and motions from your config and plugins (`editor.motion.register(…)`).
- Grammars for more languages (JSON, YAML, Markdown, Go, Rust).
