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

## `editor.log(message)`

Write a line to the **Vedik Config** output channel (leader <kbd>v</kbd> <kbd>l</kbd>). It doesn't
return a promise.

## Node.js

Config code runs in a Node.js process, so `node:fs`, `node:child_process`, `fetch` and npm
packages (installed in `~/.vedik`) all work directly.

## Coming next

The API grows with each milestone. Planned additions include `editor.buffers` and
editing (`editor.edit`), `editor.motion.register` for custom Vim motions, `editor.index` (M2–M3) and `editor.debug`
(M4). See the [roadmap](/docs/project/roadmap/).
