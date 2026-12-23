---
title: Commands
description: Define your own commands in config.ts.
sidebar:
  order: 2
---

<span class="status available">Available</span>

In Vanta, **every action is a command**: keyboard shortcuts, the leader popup, menus, your config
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
| `title` | yes | Shown in the leader popup and in **Vanta: List Vanta Commands** |
| `description` | no | Longer explanation |
| `run(editor, ...args)` | yes | Can be `async`. The return value goes back to the caller if it can be serialized |

If an id is already taken (by Vanta or an earlier registration), your command is **skipped** and
a warning is written to the **Vanta Config** log.

## Running commands

- Bind them to keys: see [Keymaps](/docs/config/keymaps/).
- **Vanta: List Vanta Commands** (leader <kbd>v</kbd> <kbd>k</kbd>) lists every Vanta and config
  command.
- They're also registered with the workbench, so `keybindings.json` and other extensions can call
  them by id.

:::note
Config commands don't show up in the <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> palette yet,
because the palette only lists commands that extensions declare up front. Use **List Vanta
Commands** or the leader popup for now.
:::

## Calling other commands

`editor.commands.execute(id, ...args)` runs **any** command: Vanta's, the workbench's
(`workbench.action.files.save`) or an extension's (`flutter.hotReload`):

```ts
'user.saveAndReload': {
	title: 'Save and hot reload',
	async run(editor) {
		await editor.commands.execute('workbench.action.files.saveAll');
		await editor.commands.execute('flutter.hotReload');
	},
},
```
