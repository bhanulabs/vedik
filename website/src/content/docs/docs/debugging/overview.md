---
title: Debugging
description: Full DAP debugging, debug configurations and a debug API in config.ts, and Smart Step Into.
sidebar:
  order: 1
  badge:
    text: M4
    variant: note
---

<span class="status available">Debugger, config.ts configurations, editor.debug, Smart Step Into: available</span>
<span class="status planned">Frame → project index, inline values: planned · M4</span>

## The debugger

Vedik includes Code-OSS's complete debugger, built on the **Debug Adapter Protocol (DAP)**:

- Breakpoints: line, conditional, hit-count, logpoints, function, exception and inline.
- Variables, watches, call stack, threads, and a debug console that evaluates expressions.
- Step over, into and out; restart frame where supported.
- Launch and attach, `launch.json`, and multiple sessions at once.

Debug adapters come with language extensions from Open VSX:

| Language | Adapter |
|---|---|
| JavaScript / TypeScript / Node.js | Built-in (js-debug) |
| Dart / Flutter | Dart-Code |
| Python | debugpy (`ms-python.debugpy`) |
| Go | Delve (`golang.go`) |
| Rust, C, C++ | CodeLLDB (`vadimcn.vscode-lldb`) |
| Java | Java Debug (`vscjava.vscode-java-debug`) |

## Debug configurations in config.ts

Define launch configurations in `~/.vedik/config.ts`, next to (or instead of) `launch.json`.
They show in Run and Debug, and **Vedik: Start Debugging…** (leader <kbd>d</kbd> <kbd>d</kbd>)
lists both:

```ts
debug: {
	configurations: [
		{ name: 'Flutter', type: 'dart', request: 'launch', program: 'lib/main.dart' },
		{ name: 'API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--reload'] },
	],
},
```

Details: [Debug configurations](/docs/config/overview/#debug-configurations).

## Smart Step Into

When a line has several calls (`repo.fetch(parse(id), opts.cache())`), Step Into enters the first.
**Smart Step Into** (<kbd>Shift</kbd>+<kbd>F7</kbd> while paused, leader <kbd>d</kbd> <kbd>s</kbd>)
lists the calls in the order they run, highlights each as you move through the list, and steps
into the one you pick. Tree-sitter finds the calls (Dart, TypeScript, JavaScript, Python); the
debugger's step-in targets are used where it has them. See
[Smart Step Into](/docs/config/editor-api/#smart-step-into).

## Scripting the debugger

[`editor.debug`](/docs/config/editor-api/#editordebug) starts, steps and inspects sessions from
your commands (`start`, `stepOver`, `smartStepInto('load')`, `callStack`, `variables`,
`evaluate`, `breakpoints.add`…), and the `onDebugStart`, `onDebugPause` and `onDebugEnd`
[hooks](/docs/config/hooks/) react to sessions:

```ts
hooks: {
	onDebugPause: async (session, frame, editor) => {
		if (frame) editor.log(`${session.name} paused in ${frame.name} at line ${frame.line + 1}`);
	},
},
```

## Keys

The leader <kbd>d</kbd> group: <kbd>d</kbd> start (pick), <kbd>D</kbd> start (F5), <kbd>b</kbd> /
<kbd>B</kbd> toggle / remove all breakpoints, <kbd>c</kbd> continue, <kbd>n</kbd> / <kbd>i</kbd> /
<kbd>o</kbd> step over / into / out, <kbd>s</kbd> Smart Step Into, <kbd>r</kbd> restart,
<kbd>q</kbd> stop, <kbd>e</kbd> evaluate the selection, <kbd>v</kbd> the Run and Debug view.

## Coming next

- **Stack frame → project index.** From any frame, jump to the declaration, usages,
  implementations and related tests.
- **Better inline values** next to the executing line.
- **AI-assisted debugging** with [Claude](/docs/ai/claude-agent/). Evaluating expressions runs code, so
  every evaluation Claude requests needs your explicit approval.
