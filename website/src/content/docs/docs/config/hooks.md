---
title: Hooks
description: Run your code when things happen in the editor.
sidebar:
  order: 4
---

<span class="status available">Available</span>

Hooks run your code around editor events.

```ts
hooks: {
	afterFileSave: async (file, editor) => {
		if (file.languageId === 'dart') {
			await editor.terminal.run('dart format ' + JSON.stringify(file.path), { name: 'Format' });
		}
	},
	onConfigLoaded: (editor) => editor.log('Config ready'),
},
```

## Available hooks

| Hook | Arguments | When |
|---|---|---|
| `afterFileSave` | `file: { path, languageId }`, `editor` | After any document is saved |
| `onConfigLoaded` | `editor` | Each time your config (re)loads successfully |
| `onDebugStart` | `session: { id, name, type, configuration }`, `editor` | A debug session started (a debugger may start child sessions too) |
| `onDebugPause` | `session`, `frame: { id, name, path, line, column }` or `undefined`, `editor` | The debugger stopped: breakpoint, step, exception, pause |
| `onDebugEnd` | `session`, `editor` | A debug session ended |
| `beforeFileSave` <span class="status planned">Planned</span> | `file`, `editor`, `{ cancel }` | Before saving; may cancel the save |

An unknown hook name is a config error, so typos don't fail silently.

## Guarantees

- **Isolated:** a hook that throws is logged to **Vedik Config** and never affects the editor or
  other hooks.
- **Time-limited:** each hook handler has **5 seconds**. A slow handler is reported and skipped,
  and its `signal` is aborted.
- **Ordered:** handlers run in priority order, then in registration order. Your config's hooks
  share this pipeline with Vedik's own handlers (and plugins' handlers, once
  [plugins](/docs/extensions/native-plugins/) ship).
- **Not re-entrant:** if a hook triggers itself (say `afterFileSave` saves a file), the nested
  run is skipped instead of looping forever.
- **Cancellation is explicit:** only hooks declared cancellable (`beforeFileSave`) can stop the
  operation. An error is never treated as "cancel".
