---
title: Editor API
description: Everything config code can ask the editor to do.
sidebar:
  order: 5
---

<span class="status available">Available</span> · API version 1

Commands and hooks receive an `editor` object. Every call travels to the editor over RPC, so
every method except `log` returns a `Promise`.

## `editor.commands`

| Method | Description |
|---|---|
| `execute<T>(command, ...args): Promise<T>` | Run any command (Vedik, workbench or extension), from [`commands`](/docs/config/commands/#the-commands-catalog) or by id. Rejects if it fails or doesn't exist |

## `editor.ui`

| Method | Description |
|---|---|
| `message(text)` | Information notification. Resolves immediately, without waiting for dismissal |
| `warning(text)` | Warning notification |
| `error(text)` | Error notification |
| `pick(items, { placeholder? })` | Quick pick. Resolves to the chosen string, or `undefined` |
| `input({ prompt?, value? })` | Input box. Resolves to the text, or `undefined` if cancelled |

## `editor.workspace`

| Method | Description |
|---|---|
| `folders(): Promise<string[]>` | Absolute paths of the open workspace folders |
| `activeFile()` | `{ path, languageId }` of the active editor, or `undefined` |

## `editor.terminal`

| Method | Description |
|---|---|
| `run(command, { name?, cwd? })` | Send a command to a terminal named `name` (default `Vedik`), creating it if needed |

## `editor.syntax`

Jump and select by structure in the active editor, with [Tree-sitter](/docs/editing/text-objects/)
(Dart, TypeScript, JavaScript, Python). Every cursor moves. Each method resolves `true` if it
found something, `false` if not (the status bar says so).

| Method | Description |
|---|---|
| `gotoNextFunction({ select? })` / `gotoPreviousFunction(…)` | Move to the next / previous function or method. `select: true` extends the selection instead |
| `gotoNextClass()` / `gotoPreviousClass()` | Class, interface, enum, mixin, extension |
| `gotoNextBlock()` / `gotoPreviousBlock()` | `{ … }` body; Python: indented block |
| `gotoNextVariable()` / `gotoPreviousVariable()` | Declaration or assignment |
| `gotoNextParameter()`, `gotoNextConditional()`, `gotoNextLoop()`, `gotoNextCall()`, `gotoNextComment()`, `gotoNextWidget()` | The same for parameters and arguments, `if`/`switch`, loops, calls, comments and Flutter widgets, each with a `gotoPrevious…` |
| `selectFunction({ inner? })`, `selectClass()`, `selectBlock()`, `selectVariable()`… | Select the one around each cursor. `inner: true`: just the body, contents or value |
| `gotoNext(kind)`, `gotoPrevious(kind)`, `select(kind, { inner? })` | Any kind by name, including [ones you define](/docs/editing/text-objects/#advanced-defining-kinds-with-queries) |

```ts
commands: {
	'user.nextFunction': { title: 'Next function', run: (editor) => editor.syntax.gotoNextFunction() },
	'user.nextFunctionOrClass': {
		title: 'Next function, else next class',
		run: async (editor) => (await editor.syntax.gotoNextFunction()) || editor.syntax.gotoNextClass(),
	},
},
keymaps: {
	leader: { 'u f': 'user.nextFunction' },
	normal: { '] f': 'user.nextFunctionOrClass' }, // replaces Vim's ]f
},
```

### The syntax tree

For logic of your own, read the [Tree-sitter](https://tree-sitter.github.io/) tree of the active
file. Run **Vedik: Inspect Syntax Tree** (leader <kbd>e</kbd> <kbd>i</kbd>) to see node types and
fields at the cursor.

| Method | Description |
|---|---|
| `nodeAt(position?)` | The smallest named node at a position (default: the cursor) |
| `root()` | The file's root node |
| `query(source, { node? })` | Run a [Tree-sitter query](https://tree-sitter.github.io/tree-sitter/using-parsers/queries/) over the file or within `node`: `{ pattern, captures: [{ name, node }] }[]` |
| `captures(source, name, { node? })` | The nodes of one capture, in document order |

These resolve `undefined` (or `[]`) when there's no active editor or no grammar for the file's
language. Queries support Tree-sitter's predicates (`#eq?`, `#match?`, `#any-of?`) and Neovim's
(`#has-parent?`, `#has-ancestor?`, `#kind-eq?` and their `not-` forms); captures starting with `_`
are left out. A query that doesn't compile rejects with Tree-sitter's message.

A **node** is a snapshot: `type`, `named`, `field` (its field in the parent, like `name` or
`body`), `start` and `end` (`{ line, character, offset }`), `text`, `childCount`,
`namedChildCount` and `hasError`. Its methods ask the editor:

| Method | Returns |
|---|---|
| `parent()`, `nextSibling()`, `previousSibling()`, `nextNamedSibling()`, `previousNamedSibling()` | A node, or `undefined` |
| `children()`, `namedChildren()` | Nodes |
| `childForField(field)` | The child in a field: `childForField('name')` on a function |
| `closest(types)` | The node itself or its nearest ancestor of one of the types |
| `descendantsOfType(types)` | Descendants of the types, in document order |

A node belongs to a version of the file: after an edit its methods throw "The file changed since
this node was read". Get it again with `nodeAt()` or `query()`.

## `editor.selections`

| Method | Description |
|---|---|
| `get()` | The active editor's selections, primary first: `{ anchor, active }`, each `{ line, character, offset }` |
| `set(selections)` | Replace them and reveal the first. Each is a position (a cursor) or `{ anchor, active }`; a position is an offset, `{ line, character }` or a node's `start` / `end` |

Together they let you write your own motions:

```ts
'user.nextTest': {
	title: 'Next test case',
	run: async (editor) => {
		const [cursor] = await editor.selections.get();
		const tests = await editor.syntax.captures(
			'(call_expression function: (identifier) @_name (#any-of? @_name "it" "test")) @test',
			'test',
		);
		const next = tests.find((test) => test.start.offset > cursor.active.offset);
		if (next) await editor.selections.set([next.start]);
	},
},
'user.showFunctionName': {
	title: 'Show function name',
	run: async (editor) => {
		const fn = await (await editor.syntax.nodeAt())?.closest(['function_declaration', 'method_definition']);
		const name = await fn?.childForField('name');
		await editor.ui.message(name ? `In ${name.text}` : 'Not in a function');
	},
},
```

## `editor.text`

Read and change the text of the active editor's file. Each change is one undo step, and every
call rejects when no file is open in an editor.

| Method | Does |
|---|---|
| `insert(text, { at? })` | Type `text` at every cursor, replacing selected text; the cursors end up after it. With `at` (a position), insert there and leave the cursors alone |
| `replace(range, text)` | Replace the text of a range |
| `delete(range)` | Delete the text of a range |
| `get(range?)` | The whole file, or the text of a range |
| `line(line?)` | One line (zero-based; default: the cursor's line), without its line break |
| `selected()` | The text of the main selection; `''` when it's just a cursor |

A **range** is `{ start, end }` with positions: offsets, `{ line, character }`, or a node's
`start` / `end`. So a syntax node is a range itself: `editor.text.replace(node, 'x')`.

Text goes in **as is**. Unlike the `editor.action.insertSnippet` command, `$` and `}` need no
escaping. Line breaks follow the file's (`\n` becomes `\r\n` in a CRLF file).

```ts
'user.greetHere': {
	title: 'Write a greeting at the cursor',
	run: async (editor) => {
		const name = await editor.ui.input({ prompt: 'Who?' });
		if (name) await editor.text.insert(`Nice to meet you, ${name}`);
	},
},
'user.renameFunction': {
	title: 'Rename the function around the cursor',
	run: async (editor) => {
		const fn = await (await editor.syntax.nodeAt())?.closest(['function_declaration', 'method_definition']);
		const name = await fn?.childForField('name');
		const newName = name && (await editor.ui.input({ prompt: 'New name', value: name.text }));
		if (name && newName) await editor.text.replace(name, newName);
	},
},
```

## `editor.cursor`

Move the cursor in the active editor. Moves act on **every cursor**, like the arrow keys; with
`select: true` they extend each selection instead of moving it.

| Method | Moves to |
|---|---|
| `up(n?)`, `down(n?)` | `n` lines up / down (default 1), keeping the visual column |
| `left(n?)`, `right(n?)` | `n` characters left / right |
| `nextWord(n?)`, `previousWord(n?)` | The start of the next / previous word |
| `lineStart({ skipIndent? })` | The start of the line; `skipIndent: true`: its first non-blank character |
| `lineEnd()`, `top()`, `bottom()` | The end of the line, the start / end of the file |
| `moveTo(position)` | A position: an offset, `{ line, character }` or a node's `start` / `end`. Leaves one cursor and scrolls to it |
| `position()` | Doesn't move: resolves to the main cursor's `{ line, character, offset }` |

The moves that take a count also take options: `down(3)` is `down({ count: 3 })`, and
`down({ count: 3, select: true })` selects three lines down. Lines and characters are zero-based.

```ts
'user.selectLine': {
	title: 'Select the line (without its indent)',
	run: async (editor) => {
		await editor.cursor.lineStart({ skipIndent: true });
		await editor.cursor.lineEnd({ select: true });
	},
},
'user.gotoFunctionName': {
	title: 'Go to the name of this function',
	run: async (editor) => {
		const fn = await (await editor.syntax.nodeAt())?.closest(['function_declaration', 'method_definition']);
		const name = await fn?.childForField('name');
		if (name) await editor.cursor.moveTo(name.start);
	},
},
```

For several cursors at chosen places, use [`editor.selections.set`](#editorselections).

## `editor.log(message)`

Write a line to the **Vedik Config** output channel (leader <kbd>v</kbd> <kbd>l</kbd>). It doesn't
return a promise.

## Node.js

Config code runs in a Node.js process, so `node:fs`, `node:child_process`, `fetch` and npm
packages (installed in `~/.vedik`) all work directly.

## Coming next

The API grows with each milestone. Planned additions include `editor.buffers`,
`editor.motion.register` for custom Vim motions, `editor.index` (queries over the project index) and `editor.debug`
(M4). See the [roadmap](/docs/project/roadmap/).
