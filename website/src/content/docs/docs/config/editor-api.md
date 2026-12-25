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

## `editor.debug`

Start, step and inspect debug sessions, and set breakpoints. The debugger of each language does the
work (Dart & Flutter, Python's debugpy, the built-in JavaScript/TypeScript debugger…); `editor.debug`
drives it the way the Run and Debug view does. Lines and columns are zero-based, like the rest of
the API.

```ts
'user.debugHere': {
  title: 'Debug: break here and run',
  run: async (editor) => {
    await editor.debug.breakpoints.add();          // on the cursor's line
    await editor.debug.start('Flutter (debug)');   // a launch.json configuration, by name
  },
},
```

| Call | What it does |
|---|---|
| `start(config?, { noDebug? })` | Start a launch.json configuration by name, a configuration object (`{ type, request, name, … }`), or with no argument the one selected in Run and Debug, like <kbd>F5</kbd>. Resolves `true` once the session started |
| `stop({ all? })` | Stop the active session, or all of them |
| `restart()`, `continue()`, `pause()` | Control the active session |
| `stepOver()`, `stepInto()`, `stepOut()` | Step the paused thread |
| `smartStepInto(call?)` | Step into one of the calls on the paused line, not just the first: `smartStepInto('load')` enters `repo.load(…)`; with no name it asks, like <kbd>Shift</kbd>+<kbd>F7</kbd>. Resolves `true` once it's in that call |
| `session()`, `sessions()` | The active session and all running ones: `{ id, name, type, configuration }` |
| `isPaused()` | Whether the active session is stopped at a breakpoint, a step or an exception |
| `callStack()` | The paused thread's frames, top first: `{ id, name, path, line, column }`; empty while running |
| `variables(frame?)` | Scopes and their variables, `[{ name, variables: [{ name, value, type, expandable }] }]`, of a frame (default: the focused one, else the top). Expensive scopes such as Globals come without their variables |
| `evaluate(expression, { frame? })` | Evaluate in a frame, as the Debug Console does, and return the result as text |

A config can also start a debugger with an inline configuration, so a command can carry its own
launch setup:

```ts
await editor.debug.start({
  type: 'node', request: 'launch', name: 'Script',
  program: '${workspaceFolder}/scripts/seed.js',
});
```

### Smart Step Into

On a line like `const user = repo.load(parse(id), opts.cache());`, Step Into enters `parse` first.
**Smart Step Into** (<kbd>Shift</kbd>+<kbd>F7</kbd> while paused, leader <kbd>d</kbd> <kbd>s</kbd>,
or `editor.debug.smartStepInto()`) lists the line's calls in the order they run, highlights each in
the editor as you move through the list, and steps into the one you pick.

Vedik finds the calls with Tree-sitter (Dart, TypeScript, JavaScript, Python). When the debugger
offers step-in targets for a call, Vedik uses them; for the others it steps in, and back out of
the calls you didn't pick, until it's in yours. Calls inside a callback written on the line
(`items.map((i) => f(i))`) aren't listed: they run later.

### Breakpoints

`editor.debug.breakpoints` works on source-line breakpoints. A location is `{ path?, line }`: a
path absolute or relative to the workspace folder, and without one the active file. With no
location at all, the cursor's line.

```ts
await editor.debug.breakpoints.add({ path: 'lib/main.dart', line: 41 }, { condition: 'count > 3' });
await editor.debug.breakpoints.add(undefined, { logMessage: 'user is {user.name}' }); // a logpoint
await editor.debug.breakpoints.toggle();     // on the cursor's line
const all = await editor.debug.breakpoints.list();
await editor.debug.breakpoints.clear('lib/main.dart');
```

`add` takes `condition`, `hitCondition` (`> 5`, `% 10`…, as the debugger understands it) and
`logMessage`, which turns the breakpoint into a logpoint; it replaces a breakpoint already on that
line. `remove` and `toggle` resolve whether a breakpoint was removed or is now there.

For reacting to sessions, see the `onDebugStart`, `onDebugPause` and `onDebugEnd`
[hooks](/docs/config/hooks/).

## `editor.refactor`

The language servers' refactorings and [Safe Delete](/docs/intelligence/refactoring/), at the
cursor or selection.

| Call | What it does |
|---|---|
| `list()` | What Refactor This… would offer: `[{ title, kind, disabled? }]`, with kinds like `refactor.extract.function`, `refactor.inline`, `rename`, `safeDelete` |
| `run(titleOrKind)` | Run one by title, or the first whose kind is or starts with `titleOrKind` (`'refactor.extract.constant'`, `'refactor.extract'`). Resolves `true` once applied |
| `rename(newName?)` | Rename the symbol at the cursor everywhere; with no name, the rename box opens |
| `safeDelete({ force?, preview? })` | Delete the declaration at the cursor if nothing uses it: `{ name, deleted, usages, confirmed }`. With usages, nothing is deleted unless `force`; `preview` shows the change first |

```ts
// Select an expression, then:
await editor.refactor.run('refactor.extract.constant');
```

## `editor.index`

Queries on Vedik's [project index](/docs/intelligence/project-index/): files, declarations,
imports and where names occur. It's fast, and it's ready before language servers start. Lines and
columns are zero-based.

| Call | What it gives |
|---|---|
| `status()` | `{ state, files, symbols, libraries }`, or `undefined` when the index isn't running |
| `files(query, { limit? })` | Files whose path matches (fuzzy, like Search Everywhere): `[{ path, relativePath, library? }]` |
| `symbols(query, { kind?, exact?, limit? })` | Declarations: `[{ name, kind, container?, path, relativePath, line, column }]`. `exact` matches the name only; `kind` filters (`'class'`, `'function'`…) |
| `usages(name)` | Every place the name occurs (unsaved editors included): `[{ path, relativePath, line, column, kind, container?, text }]`, with kinds `declaration`, `import`, `call`, `type`, `write` and `read` |
| `dependencies(path?)` | A file's `imports` (`{ specifier, path?, line }`) and `importedBy` (`{ path, line }`). The path is absolute or workspace-relative; the default is the active file |
| `graph()` | The project's import graph: `{ files, edges: [importer, imported][], cycles }` |
| `unused()` | What [Find Unused Code](/docs/intelligence/dependency-graph/#unused-code) finds: `{ files, symbols }` |

```ts
const [repo] = await editor.index.symbols('Repo', { kind: 'class', exact: true });
const calls = (await editor.index.usages('load')).filter((u) => u.kind === 'call');
const { importedBy } = await editor.index.dependencies('lib/data/repo.dart');
```

## `editor.log(message)`

Write a line to the **Vedik Config** output channel (leader <kbd>v</kbd> <kbd>l</kbd>). It doesn't
return a promise.

## Node.js

Config code runs in a Node.js process, so `node:fs`, `node:child_process`, `fetch` and npm
packages (installed in `~/.vedik`) all work directly.

## Coming next

The API grows with each milestone. Planned additions include `editor.buffers` and
`editor.motion.register` for custom Vim motions. See the [roadmap](/docs/project/roadmap/).

[Native plugins](/docs/extensions/native-plugins/) use this same API, limited to the permissions
you allow them.
