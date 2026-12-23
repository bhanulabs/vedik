---
title: Structural text objects & motions
description: Select, change and jump by function, class and argument, in any supported language.
sidebar:
  order: 4
---

<span class="status available">Available</span> in [Vim mode](/docs/editing/hybrid-editing/) for
Dart, TypeScript, TSX, JavaScript and Python.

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

Combine them with any operator or with visual mode:

- `daf`: delete the whole function.
- `cif`: rewrite a function's body.
- `cia`: change the argument under the cursor.
- `daa`: delete an argument and its comma.
- `vac`: select the class.
- `2]f`: jump two functions ahead.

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

## Coming next

- A Flutter widget text object (a whole widget constructor call), and *wrap with widget* /
  *unwrap widget* as operators.
- Custom objects and motions from your config and plugins (`editor.motion.register(…)`).
- Grammars for more languages (JSON, YAML, Markdown, Go, Rust).
