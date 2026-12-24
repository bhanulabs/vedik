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

You get completions and type errors in `config.ts` as you type.

## Shape of a config

```ts
import { defineConfig } from 'vedik';

export default defineConfig({
	leader: 'space',                 // leader key (see Keymaps)
	commands: { /* id → { title, run } */ },
	keymaps: {
		leader: { /* 'keys': 'command.id' */ },
		normal: { /* Vim normal-mode bindings */ },
	},
	hooks: { /* afterFileSave, onConfigLoaded */ },
});
```

- [Commands](/docs/config/commands/): add your own actions.
- [Keymaps](/docs/config/keymaps/): bind keys to any command.
- [Hooks](/docs/config/hooks/): run code when things happen.
- [Structural navigation](/docs/editing/text-objects/#from-your-config): `editor.syntax.gotoNextFunction()`, `gotoNextBlock()`… in your commands.
- [Editor API](/docs/config/editor-api/): what your code can do.
- [Reloading & recovery](/docs/config/reloading-and-recovery/): what happens on save and on errors.

## Splitting your config

`config.ts` can import other files and npm packages. Vedik bundles everything with esbuild:

```ts
// ~/.vedik/config.ts
import { defineConfig } from 'vedik';
import { flutterCommands } from './flutter';

export default defineConfig({ commands: { ...flutterCommands } });
```

## Where it runs

Your config runs in its **own process**, not inside the editor UI. A slow or crashing config can't
freeze or crash Vedik, and it reaches the editor only through the [Editor API](/docs/config/editor-api/).

:::note[Trust]
Your config is **trusted code**, like any script you run yourself: it can use Node.js (files,
network, processes). Only put code there that you wrote or have reviewed.
:::

To try a different config folder, set `VEDIK_CONFIG_DIR` before starting Vedik.
