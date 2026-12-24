---
title: Structural text objects & motions
description: Select, change and jump by function, class, block, variable, loop and more in every supported language, and define your own with Tree-sitter queries.
sidebar:
  order: 4
---

<span class="status available">Available</span> for Dart, TypeScript, TSX, JavaScript and Python.
Text objects need [Vim mode](/docs/editing/hybrid-editing/). Jumping by structure works in both modes:
see [traditional mode](#jumping-in-traditional-mode).

Tree-sitter gives Vedik **structural text objects and motions that work the same way in every
language**. The grammar supplies the structure, so `daf` deletes a function whether it's a Dart
method, a TypeScript arrow function or a decorated Python `def`. What counts as a function, a
block or a variable comes from a small [Tree-sitter query](#how-kinds-are-defined) per language,
which you can [extend](#advanced-defining-kinds-with-queries). Your config commands can use them all through
[`editor.syntax.gotoNextFunction()`](#from-your-config) and friends.

| Key | Kind | Around / inside | Next / previous |
|---|---|---|---|
| `f` | function | `af` / `if` (body) | `]f` / `[f` |
| `c` | class (also mixins, enums, extensions, interfaces) | `ac` / `ic` (body) | `]c` / `[c` |
| `a` | parameter or argument | `aa` (with its comma) / `ia` | `]a` / `[a` |
| `k` | block | `ak` / `ik` (between the braces) | `]k` / `[k` |
| `v` | variable (declaration or assignment) | `av` / `iv` (the value) | `]v` / `[v` |
| `i` | conditional (`if`, `switch`, `? :`) | `ai` / `ii` | `]i` / `[i` |
| `l` | loop | `al` / `il` (body) | `]l` / `[l` |
| `/` | comment (consecutive lines together) | `a/` / `i/` | `]/` / `[/` |
| `x` | **Flutter widget** (Dart) | `ax` (with its comma) / `ix` | `]x` / `[x` |

There is also a `call` kind (a call and its arguments) with no key by default: give it one with
[`syntax.keys`](#vim-keys). Vim's own text objects (`w`, `p`, `b`, `(`…) keep their meaning, so
`ci(` and `cif` both work.

Combine them with any operator or with visual mode:

- `daf`: delete the whole function.
- `cif`: rewrite a function's body.
- `civ`: change the value of `const total = items.length`.
- `dak`: delete a block; `yik` copies its contents.
- `cia`: change the argument under the cursor; `daa` deletes it and its comma.
- `vac`: select the class.
- `2]f`: jump two functions ahead. `]v` walks the variables, `]l` the loops.
- `dax`: delete a widget from a `children` list, line and comma included.
- `cix`: replace the widget under the cursor (`Text('add')` → `Icon(Icons.add)`).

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
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>a</kbd> / <kbd>e</kbd> <kbd>A</kbd> | Next / previous parameter or argument |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>k</kbd> / <kbd>e</kbd> <kbd>K</kbd> | Next / previous block |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>v</kbd> / <kbd>e</kbd> <kbd>V</kbd> | Next / previous variable |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>l</kbd> / <kbd>e</kbd> <kbd>L</kbd> | Next / previous loop |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> <kbd>e</kbd> <kbd>x</kbd> / <kbd>e</kbd> <kbd>X</kbd> | Next / previous Flutter widget |

On macOS: <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd>. Every kind also has **Go to Next / Previous
…** commands in the command palette (conditional, call and comment included). Every cursor moves
to the start of its target: decorators and `export` included. **Select to Next / Previous
Function** extends the selection instead. When there is nothing further, the status bar says so.

Two commands take any kind, including [your own](#advanced-defining-kinds-with-queries), as an argument:
`vedik.syntax.jump` (`{ "kind": "return", "direction": "previous" }`) and `vedik.syntax.select`
(`{ "kind": "block", "inner": true }`), for `keybindings.json`. From config code, use
[`editor.syntax`](#from-your-config).

## What counts as what

| | Function | Class | Parameters / arguments |
|---|---|---|---|
| **Dart** | methods, functions, getters/setters, constructors, closures (signature and body together) | `class`, `mixin`, `enum`, `extension` | call arguments, parameters (including `{named}`), type arguments, list elements |
| **TypeScript / JavaScript** | functions, methods, arrow functions, function expressions, generators | classes, interfaces, enums | call arguments, parameters, type arguments and parameters, array and object elements |
| **Python** | `def` (with decorators), `lambda` | `class` (with decorators) | call arguments, parameters, list, tuple and dict elements |

Blocks are `{ … }` bodies (Python: indented blocks). Variables are declarations (`const`, `let`,
`var`, Dart `final`/`var`/typed, Python assignments) and assignments; `iv` is the value, so
`civ` replaces what a variable is set to. Conditionals are `if`/`else`, `switch`/`match` and
ternaries; `ii` is the first branch.

## Details

- **Whole lines when it makes sense.** If a function or class sits on its own lines, `af`/`ac`
  act on whole lines, so `daf` leaves no blank remains. `if` on a body in braces (or an indented
  Python block) takes the lines between the braces, and `cif` puts you on a fresh, indented line.
- **Arrow bodies.** `if` on `x => x + 1` (or Dart's `=> expr;`) selects just the expression.
- **Exports and decorators.** `af` includes `export` in TypeScript and decorators in Python.
- **Separators.** `aa` takes the argument plus the following comma and space, or the preceding
  comma for the last argument, so the list stays valid.
- **The innermost wins.** In nested code `ak`, `ai` and `al` act on the smallest block,
  conditional or loop around the cursor. Use `]k` / `[k` to move between them.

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
- Without Vim, **Vedik: Flutter: Select Widget** (<kbd>SPC</kbd> <kbd>m</kbd> <kbd>w</kbd>
  <kbd>v</kbd>) selects the same widget; run it again to grow to the enclosing widget. The
  [wrap/unwrap/move widget](/docs/languages/flutter-dart/#the-flutter-preset) actions act on this
  widget too, wherever the cursor is inside it.

## From your config

Your [`config.ts`](/docs/config/overview/) commands can jump and select by structure through
[`editor.syntax`](/docs/config/editor-api/#editorsyntax): `gotoNextFunction()`,
`gotoPreviousFunction()`, `gotoNextClass()`, `gotoNextBlock()`, `gotoNextVariable()`,
`selectFunction({ inner: true })` and so on for every kind. Bind those commands to any key,
including Vim's own: a `normal` keymap for `] f` replaces the built-in `]f`.

```ts
import { defineConfig } from 'vedik';

export default defineConfig({
	commands: {
		'user.nextFunction': { title: 'Next function', run: (editor) => editor.syntax.gotoNextFunction() },
		'user.selectFunctionBody': {
			title: 'Select function body',
			run: (editor) => editor.syntax.selectFunction({ inner: true }),
		},
		'user.nextFunctionOrClass': {
			title: 'Next function, else next class',
			run: async (editor) => (await editor.syntax.gotoNextFunction()) || editor.syntax.gotoNextClass(),
		},
	},
	keymaps: {
		leader: { 'u f': 'user.nextFunction', 'u s': 'user.selectFunctionBody' },
		normal: { '] f': 'user.nextFunctionOrClass' },
	},
});
```

For motions of your own, config code can also [read the syntax tree](/docs/config/editor-api/#the-syntax-tree)
(`editor.syntax.nodeAt()`, `query()`, `captures()`) and move the cursor with
[`editor.selections`](/docs/config/editor-api/#editorselections): a "next test case" jump is a
few lines.

The starter `config.ts` has these examples, commented out.

## Advanced: defining kinds with queries

You only need this to change **what counts** as a function, block or variable in a language, or
to add a new kind (say, `return`). Everyday customization is the commands above.

### How kinds are defined

Each language has one Tree-sitter query (Vedik's are in `packages/syntax-engine/src/queries/` in
the repository). It follows the conventions of
[nvim-treesitter-textobjects](https://github.com/nvim-treesitter/nvim-treesitter-textobjects),
so a kind is just a capture name:

| Capture | Meaning |
|---|---|
| `@<kind>.outer` | The `a<key>` range |
| `@<kind>.inner` | The `i<key>` range, from the same match as the outer one |
| `@<kind>.jump` | Optional: where `]<key>` / `[<key>` land. If a language's query has any `.jump` captures for a kind, only those are jump targets (so `.outer` alone can mark things to select but not to jump to, like callbacks); otherwise every `.outer` start is |

```scheme
; TypeScript: a function, and its body as the inner range
(function_declaration body: (statement_block) @function.inner) @function.outer

; Several nodes under one name in one match make one range: Dart's signature + body
(_ (function_signature) @function.outer . (function_body) @function.outer @function.inner)

; A list item with only `.inner`: `aa` adds the separator for you
(formal_parameters (_) @parameter.inner)
```

Captures starting with `_` are helpers and are ignored. Besides Tree-sitter's own predicates
(`#eq?`, `#match?`, `#any-of?`…), queries can use the ones from Neovim, so you can copy
queries from nvim-treesitter-textobjects:

| Predicate | True when |
|---|---|
| `(#has-parent? @c type …)` / `(#not-has-parent? …)` | The node's parent is (not) one of the types |
| `(#has-ancestor? @c type …)` / `(#not-has-ancestor? …)` | Some ancestor is (not) one of the types |
| `(#kind-eq? @c type …)` / `(#not-kind-eq? …)` | The node is (not) one of the types |
| `(#make-range! "name" @start @end)` | Directive: makes capture `name` from the start of `@start` to the end of `@end` |

Use **Vedik: Inspect Syntax Tree** (<kbd>SPC</kbd> <kbd>e</kbd> <kbd>i</kbd>) to see node types
and fields at the cursor.

### Your own kinds and targets

In [`config.ts`](/docs/config/overview/), `syntax.textObjects` adds to a language's query, by
VS Code language id (`dart`, `python`, `typescript`, `typescriptreact`, `javascript`,
`javascriptreact`). New capture names become new kinds; captures of an existing kind add targets
(for `function`, which uses `.jump` in Vedik's queries, add `@function.jump` too):

```ts
import { defineConfig } from 'vedik';

export default defineConfig({
	syntax: {
		textObjects: {
			// A new kind: `]r` / `ar` for return statements, `ir` for the returned value.
			python: '(return_statement (_)? @return.inner) @return.outer',
			// Replace Vedik's TypeScript query entirely.
			typescript: { query: '(function_declaration) @function.outer', replace: true },
		},
		keys: { r: 'return', m: 'call', i: null },
	},
});
```

- **Extend or replace.** A string (or `{ query }`) is added to Vedik's query. With
  `replace: true`, only your query is used for that language.
- **Errors don't break editing.** A query that doesn't compile (an unknown node type, a typo, an
  unsupported predicate) is reported in a notification and the **Vedik Config** log, with
  Tree-sitter's message, and that language keeps Vedik's query.
- **Hot reload.** Save `config.ts` and the new query is used immediately.

#### Vim keys

`syntax.keys` maps a Vim key to a kind, over the defaults in the table at the top: `r: 'return'`
gives `]r`, `[r`, `ar` and `ir`. `null` removes a default (`i: null` frees `ai`/`ii` and
`]i`/`[i`). Keys are one character, and Vim's own text objects (`w W p b B ( ) { } [ ] < > " '`
and backtick) can't be taken.

To just move a built-in kind to another key, use the **Navigation** section of the [settings page](/docs/config/settings/) instead; `syntax.keys` in config.ts wins over it, key by key.

In traditional mode, reach a kind of your own with `editor.syntax.gotoNext('return')` in a
command.

## Coming next

- Grammars and queries for more languages (Go, Rust, Java, Kotlin, JSON, YAML, Markdown).
