---
title: Commands
description: Define your own commands in config.ts.
sidebar:
  order: 2
---

<span class="status available">Available</span>

In Vedik, **every action is a command**: keyboard shortcuts, the leader popup, menus, your config
and (later) AI agents all run the same commands. Your config can add new ones.

```ts
commands: {
	'user.hello': {
		title: 'Say hello',
		run: (editor) => editor.ui.message('Hello!'),
	},
	'user.newWidget': {
		title: 'Flutter: new widget file',
		description: 'Ask for a name and create lib/widgets/<name>.dart',
		async run(editor) {
			const name = await editor.ui.input({ prompt: 'Widget name' });
			if (!name) return;
			const [root] = await editor.workspace.folders();
			editor.log(`Creating ${name} in ${root}`);
			// your config can use Node.js directly, e.g. node:fs
		},
	},
},
```

## Rules

| Field | Required | Notes |
|---|---|---|
| id (the key) | yes | Must be **dotted**, e.g. `user.hello`. Use a `user.` prefix for your own commands |
| `title` | yes | Shown in the leader popup and in **Vedik: List Vedik Commands** |
| `description` | no | Longer explanation |
| `run(editor, ...args)` | yes | Can be `async`. The return value goes back to the caller if it can be serialized |

If an id is already taken (by Vedik or an earlier registration), your command is **skipped** and
a warning is written to the **Vedik Config** log.

## Running commands

- Bind them to keys: see [Keymaps](/docs/config/keymaps/).
- **Vedik: List Vedik Commands** (leader <kbd>v</kbd> <kbd>k</kbd>) lists every Vedik and config
  command.
- They're also registered with the workbench, so `keybindings.json` and other extensions can call
  them by id.

:::note
Config commands don't show up in the <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> palette yet,
because the palette only lists commands that extensions declare up front. Use **List Vedik
Commands** or the leader popup for now.
:::

## Calling other commands

`editor.commands.execute(command, ...args)` runs **any** command: Vedik's, the workbench's or an
extension's. Pass it a command from `commands`, or an id string:

```ts
import { defineConfig, commands } from 'vedik';
// …
'user.saveAndReload': {
	title: 'Save and hot reload',
	async run(editor) {
		await editor.commands.execute(commands.workbench.action.files.saveAll);
		await editor.commands.execute(commands.flutter.hotReload);
	},
},
```

## The `commands` catalog

`commands` holds every command in your editor as an object, so you get completions, a hover with
the command's title, and a type error for a typo, where an id string would fail silently. Its path
is the command's id: `workbench.action.files.save` is `commands.workbench.action.files.save`.
Parts that aren't plain names use brackets: `commands['my-extension'].doThing`.

Vedik builds its types from the commands it finds: built-in ones, Vedik's, and those of every
installed extension (`~/.vedik/types/commands.d.ts`, rewritten when Vedik starts and when you
install or remove an extension). So `commands.flutter.hotReload` is there once the Flutter
extension is installed.

Id strings keep working everywhere a command goes. Use them for your own commands
(`'user.hello'`), and for commands of extensions your config should work without.

| | Command object | Id string |
|---|---|---|
| Completions and hover | Yes | No |
| Typo | Type error | Fails when the key is pressed |
| Commands of extensions that aren't installed | Type error | Works (does nothing until installed) |
