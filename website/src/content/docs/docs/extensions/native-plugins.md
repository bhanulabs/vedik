---
title: Native plugins
description: Vedik's own plugins, written like your config, each in its own process with the permissions you allow.
sidebar:
  order: 2
---

<span class="status available">Available</span>

Next to VS Code extensions, Vedik has **native plugins**. You write them like your
[config](/docs/config/overview/): the same [Editor API](/docs/config/editor-api/), commands, key
bindings and hooks. But a plugin only gets the **permissions you allow it**, and it runs in its
own process that can't touch anything else.

## Your first plugin

Run **Vedik: New Plugin…** and type an id such as `import-stats`. Vedik creates
`~/.vedik/plugins/import-stats/` with:

- a `package.json` that lists the permissions the plugin asks for;
- an `index.ts` with an example command.

It then asks whether to allow the plugin and loads it. Each time you save, the plugin reloads.

```ts
// ~/.vedik/plugins/import-stats/index.ts
import { definePlugin } from 'vedik';

export default definePlugin({
	commands: {
		'import-stats.top': {
			title: 'Most imported files',
			async run(editor) {
				const { edges } = await editor.index.graph();
				const counts = new Map<string, number>();
				for (const [, imported] of edges) counts.set(imported, (counts.get(imported) ?? 0) + 1);
				const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10);
				await editor.ui.pick(top.map(([file, n]) => `${n}  ${file}`));
			},
		},
	},
	keymaps: { leader: { 'p t': 'import-stats.top' } },
	activate(editor, context) {
		editor.log(`active, data in ${context.storagePath}`);
	},
	deactivate() {},
});
```

```json
// ~/.vedik/plugins/import-stats/package.json
{
	"name": "import-stats",
	"version": "0.1.0",
	"displayName": "Import Stats",
	"vedik": { "apiVersion": 1, "permissions": ["commands.register", "workspace.read"] }
}
```

- **The plugin's id** is `vedik.id`, or the package name without its scope. Its command ids must
  start with `<id>.`.
- **The entry file** is `vedik.main`, else `main`, else the first that exists of `index.ts`,
  `src/index.ts`, `index.js` or `dist/index.js`. TypeScript and npm packages are bundled like your
  config's.
- **`activate(editor, context)`** runs once the plugin loads (10 seconds at most).
  `context` has the plugin's `id`, its folder `path`, its allowed `permissions`, and
  `storagePath`, a folder the plugin can always read and write.
- **`deactivate()`** runs before the plugin unloads or reloads.
- **Logs:** `editor.log()` writes to the **Vedik Plugins** output channel.

`~/.vedik/types` gives plugins in `~/.vedik/plugins/` completions and type checking, the same as
config.ts.

## Installing someone else's plugin

A plugin published on npm is a package with a `vedik` field. Install it with **Vedik: Install
Packages for Config…**, then list it in config.ts:

```ts
export default defineConfig({
	plugins: [
		'vedik-import-stats',        // an npm package in ~/.vedik/node_modules
		'../work/our-team-plugin',   // or a folder (relative to ~/.vedik, or absolute)
	],
});
```

Every plugin in `~/.vedik/plugins/` loads without being listed.

## Permissions

The first time a plugin loads, Vedik shows its name, version and folder, and what it asks to do.
If you click **Allow**, Vedik remembers your answer for that plugin and folder. It asks again only
if a new version wants more permissions. If you click **Don't Allow**, the plugin stays off until
you allow it from the Plugins menu.

| Permission | Lets the plugin |
|---|---|
| `commands.register` | Add commands (its own ids) and key bindings for them |
| `commands.execute` | Run any command: Vedik's, built-in and other extensions'. Also bind keys to them |
| `workspace.read` | Read workspace files, the editor's text, selections and syntax tree, and the [project index](/docs/config/editor-api/#editorindex). Use the `afterFileSave` hook |
| `workspace.write` | Change files: edit text, write workspace files, refactor |
| `terminal.execute` | Run programs and shell commands (`editor.terminal`, `child_process`) |
| `network.request` | Connect to the network (`fetch`, `http`, sockets) |
| `debug` | Start, control and inspect debug sessions, and evaluate code in them. Use the debug hooks |

Without any permissions, a plugin can still show messages and pickers, and use its own storage
folder.

### How they're enforced

- **The editor checks every API call.** A call needs its permission, otherwise it fails with a
  message like `The plugin "import-stats" doesn't have the "workspace.write" permission (needed for
  text.insert)`.
- **The editor checks what the plugin contributes.** Commands must be the plugin's own. Key
  bindings to other commands need `commands.execute`. Each hook needs its permission.
- **Node's permission model limits the plugin's process.** The process can read only its own
  folder, plus the workspace with `workspace.read`. It can write only its storage folder, plus the
  workspace with `workspace.write`. Child processes need `terminal.execute`. Workers, native addons
  and the inspector are off.
- **Network use is refused inside the process** without `network.request`. This is best effort:
  Node 24 has no flag for the network, so Vedik guards Node's socket APIs.
- **A crash only stops that plugin.** The Plugins menu shows what happened, and **Reload** starts
  it again.

:::caution[What permissions can't promise]
`commands.execute` and `terminal.execute` are effectively full access: some command, or some
program, can do anything you can. Node's permission model also isn't a security boundary against
code written to break out of it. Allow plugins whose authors you trust, as you would any extension.
:::

## The Plugins menu

**Vedik: Plugins** (leader <kbd>v</kbd> <kbd>p</kbd>) lists every plugin with its version,
permissions and state: active, asking for permission, not allowed, disabled or failed (with the
reason). Pick a plugin to:
- allow it, or revoke its permissions;
- disable or enable it;
- reload it;
- open its entry file or reveal its folder;
- run one of its commands.

The menu also has **New Plugin…**, **Reload Plugins** and **Show Log**.

## Coming next

- `ui.register`: panels, views and status bar items.
- `configuration.read`: reading Vedik's settings.
- Plugins that ship with a workspace (`.vedik/plugins`).
- Shareable **workspace presets** such as "Flutter", "FastAPI" or "Minimal writing", which bundle
  plugins, keymaps and layout.
