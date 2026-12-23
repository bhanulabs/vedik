---
title: Native plugins
description: Vanta's own plugin API, with permissions.
sidebar:
  order: 2
  badge:
    text: M5
    variant: note
---

<span class="status planned">Planned · M5</span>

Alongside VS Code extensions, Vanta will have **native plugins** built on the same programmable API
as your config: commands, keymaps, hooks, syntax queries, index queries, debug control and UI
panels.

```ts
import type { PluginContext } from 'vanta';

export function activate(context: PluginContext) {
	context.commands.register({
		id: 'projectTools.build',
		title: 'Build project',
		run: () => context.terminal.run('npm run build'),
	});

	context.subscriptions.add(
		context.events.on('workspace.opened', () => context.log('Workspace loaded')),
	);
}

export function deactivate() {}
```

## Permissions

Plugins declare what they need, and you approve it:

```json
{
	"name": "project-tools",
	"version": "1.0.0",
	"main": "./dist/index.js",
	"permissions": ["workspace.read", "commands.register", "terminal.execute"]
}
```

| Permission | Allows |
|---|---|
| `workspace.read` / `workspace.write` | Read / modify project files |
| `terminal.execute` | Run processes |
| `network.request` | Network access |
| `ui.register` | Add panels and views |
| `commands.register` | Add commands and keymaps |
| `configuration.read` | Read editor configuration |

Local plugins you trust can run with full Node.js access after you consent. Plugins from a
registry get stronger isolation.

## Shareable presets

Plugins and configs can be bundled into **workspace presets** such as "Flutter", "FastAPI" or
"Minimal writing": keymaps, commands, layout and recommended extensions in one install.
