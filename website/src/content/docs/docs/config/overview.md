---
title: Configuration overview
description: Configure Vedik in TypeScript with ~/.vedik/config.ts.
sidebar:
  order: 1
---

<span class="status available">Available</span>

Vedik is configured in **TypeScript**, not in a large JSON file. Your config is a small program:
it defines commands, binds keys and reacts to events. It is Emacs' `init.el` idea, in a language
you already know.

## Getting started

Run **Vedik: Open Config** (leader <kbd>v</kbd> <kbd>c</kbd>, or click ⚙ **Vedik** in the status
bar). The first time, Vedik creates:

| File | Purpose |
|---|---|
| `~/.vedik/config.ts` | Your config, starting from a commented example |
| `~/.vedik/tsconfig.json` | Makes `import … from 'vedik'` type-check |
| `~/.vedik/types/vedik.d.ts` | The API types, refreshed on every Vedik start |
| `~/.vedik/types/commands.d.ts` | Types for [`commands`](/docs/config/commands/#the-commands-catalog): every command in your editor |

You get completions and type errors in `config.ts` as you type. (In a
[Restricted Mode](https://code.visualstudio.com/docs/editor/workspace-trust) window TypeScript only
suggests words: trust the window, or open `~/.vedik` in its own window and trust that.)

### The examples in the starter config

The starter is a playground: a few examples are on, and the rest are written out and commented,
ready to uncomment (<kbd>Ctrl</kbd>+<kbd>/</kbd>) and save. It covers:

| Section | Examples |
|---|---|
| `leader` | Switching the leader to `,` |
| Messages and questions | `ui.pick` and `ui.input`: pick a greeting, ask a name |
| Running commands | Format and save, zen mode, insert today's date as a snippet |
| Reading and writing text | Insert a TODO or a greeting at the cursor, wrap the selection in quotes, duplicate a line, rename the function you're in |
| Moving the cursor | 10 lines down / up, select the line, go to a line number, go to the function's name, show the cursor position |
| Arguments | A command that takes arguments, called from another command |
| Terminal and project | Test the current file (Flutter, pytest or Vitest by language), `git status`, `pub get`, `build_runner` |
| Structure | Next / previous function, next block, select to the next function, select a function body or widget, "next function, else next class" |
| Syntax tree | Next test case with a query, show the function you're in, select the enclosing string, count functions |
| Keymaps | Leader bindings under <kbd>u</kbd>, overriding a default (<kbd>f</kbd> <kbd>s</kbd>), groups (<kbd>u</kbd> <kbd>o</kbd> …), Vim `normal` and `visual` bindings |
| Hooks | `onConfigLoaded`, and running a Dart test file's tests when you save it |
| Syntax | Vim jump keys (`keys`) and a new `return` kind from a Tree-sitter query |

Your config is only created once, so a new Vedik doesn't change it. To see the latest examples,
rename your `config.ts` and run **Vedik: Open Config** again.

## Shape of a config

```ts
import { defineConfig, commands } from 'vedik';

export default defineConfig({
	leader: 'space',                 // leader key (see Keymaps)
	commands: { /* id → { title, run } */ },
	keymaps: {
		leader: { /* 'keys': commands.some.command, or 'command.id' */ },
		normal: { /* Vim normal-mode bindings */ },
	},
	hooks: { /* afterFileSave, onConfigLoaded, onDebugPause… */ },
	debug: { configurations: [ /* like launch.json */ ] },
	plugins: [ /* npm packages or folders: native plugins to load */ ],
	ai: { model: 'claude-opus-5-6', effort: 'medium', approvals: { edit: 'ask', run: 'ask' } },
});
```

- [Commands](/docs/config/commands/): add your own actions, and the [`commands` catalog](/docs/config/commands/#the-commands-catalog) of every command in your editor.
- [Keymaps](/docs/config/keymaps/): bind keys to any command.
- [Hooks](/docs/config/hooks/): run code when things happen.
- [Structural navigation](/docs/editing/text-objects/#from-your-config): `editor.syntax.gotoNextFunction()`, `gotoNextBlock()`… in your commands.
- [Editor API](/docs/config/editor-api/): what your code can do: [write text](/docs/config/editor-api/#editortext), [move the cursor](/docs/config/editor-api/#editorcursor), read the syntax tree, run commands and terminals.
- [Debug configurations](#debug-configurations) and [`editor.debug`](/docs/config/editor-api/#editordebug): start, step and inspect debug sessions from code.
- [Plugins](/docs/extensions/native-plugins/): load native plugins, each with the permissions you allow.
- [Claude](/docs/ai/claude-agent/#configuring-claude): the model, effort, what runs without asking, your instructions.
- [Settings page](/docs/config/settings/): the everyday choices, without code.
- [Reloading & recovery](/docs/config/reloading-and-recovery/): what happens on save and on errors.

## Splitting your config

`config.ts` can import other files, in `~/.vedik` or any folder under it. Vedik bundles
everything with esbuild, and saving **any** of those files reloads the config.

```text
~/.vedik/
├── config.ts
├── keymaps.ts
└── commands/
    ├── flutter.ts
    └── text.ts
```

```ts
// ~/.vedik/config.ts
import { defineConfig } from 'vedik';
import { keymaps } from './keymaps';
import { flutterCommands } from './commands/flutter';
import { textCommands } from './commands/text';

export default defineConfig({
	commands: { ...flutterCommands, ...textCommands },
	keymaps,
});
```

```ts
// ~/.vedik/commands/text.ts
import type { UserCommand } from 'vedik';

export const textCommands: Record<string, UserCommand> = {
	'user.upper': {
		title: 'Uppercase selection',
		run: async (editor) => editor.text.insert((await editor.text.selected()).toUpperCase()),
	},
};
```

## npm packages

Install packages into `~/.vedik` and import them like in any Node project. Run
**Vedik: Install Packages for Config…**, type the names (for example `date-fns lodash-es`), and
Vedik runs the install in a terminal. The config reloads when it finishes:

```ts
import { defineConfig } from 'vedik';
import { format } from 'date-fns';

export default defineConfig({
	commands: {
		'user.insertDate': {
			title: 'Insert date',
			run: (editor) => editor.text.insert(format(new Date(), 'yyyy-MM-dd')),
		},
	},
});
```

- The first install creates `~/.vedik/package.json` and also installs `@types/node`, so
  `node:fs`, `node:path` and the rest are typed. Packages that ship types complete in the
  editor right away.
- It uses npm, or pnpm, Yarn or Bun if `~/.vedik` has their lockfile. Installing from a terminal
  yourself (`cd ~/.vedik`, then `npm install …`) works just as well.
- Packages are **bundled** into the config, so ESM-only and TypeScript packages work. A package
  with native code (a `.node` addon) or that reads files next to its own source can't be bundled:
  list it under `vedik.external` in `~/.vedik/package.json`, and it's loaded from
  `node_modules` at run time instead:

  ```json
  {
  	"private": true,
  	"vedik": { "external": ["better-sqlite3"] },
  	"dependencies": { "better-sqlite3": "^12.0.0" }
  }
  ```

  Native addons must be built for the Node version inside Vedik (Electron's), not your system Node.

## Debug configurations

`debug.configurations` holds debug configurations like launch.json's, in code. They show in the
Run and Debug view's picker (under their debugger), in **Vedik: Start Debugging…** (leader
<kbd>d</kbd> <kbd>d</kbd>, which lists launch.json's too), and `editor.debug.start('<name>')`
finds them. Edit and save: the list updates with the rest of your config.

```ts
export default defineConfig({
	debug: {
		configurations: [
			{ name: 'Flutter', type: 'dart', request: 'launch', program: 'lib/main.dart' },
			{ name: 'FastAPI', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--reload'] },
			{ name: 'Current Python file', type: 'debugpy', request: 'launch', program: '${file}' },
		],
	},
});
```

- Each needs `name` (unique), `type` (the debugger: `dart`, `debugpy`, `node`…) and `request`
  (`launch` or `attach`); the rest are the debugger's own options, as in launch.json.
- Values are plain data, and `${workspaceFolder}`, `${file}` and launch.json's other variables
  work; `${workspaceFolder}` is the active file's workspace folder (or the first one).
- Being code, a list can be built: spread a shared base, or `map` over your services.
- A name in both config.ts and launch.json: config.ts's wins for `editor.debug.start`.

## Where it runs

Your config runs in its **own process**, not inside the editor UI. A slow or crashing config can't
freeze or crash Vedik, and it reaches the editor only through the [Editor API](/docs/config/editor-api/).

:::note[Trust]
Your config is **trusted code**, like any script you run yourself: it can use Node.js (files,
network, processes). Only put code there that you wrote or have reviewed.
:::

To try a different config folder, set `VEDIK_CONFIG_DIR` before starting Vedik.
