---
title: Debugging
description: Full DAP debugging, debug configurations and a debug API in config.ts, and Smart Step Into.
sidebar:
  order: 1
  badge:
    text: M4
    variant: note
---

<span class="status available">Debugger, config.ts configurations, editor.debug, Smart Step Into, frame → project index: available</span>
<span class="status planned">Inline values: planned</span>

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

Flutter (Dart-Code) and FastAPI (debugpy) are covered by an end-to-end test (`pnpm test:debug-acceptance` in the repo): a desktop
Flutter app and a FastAPI service debugged entirely from `config.ts`, with breakpoints, the call
stack, variables, evaluation, Smart Step Into and the debug hooks.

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

## From a frame to the code around it

**Go from Frame…** (right-click a frame in the Call Stack view, or leader <kbd>d</kbd> <kbd>f</kbd>
while paused) finds the function the frame is in and offers, for it:

- **Go to** its declaration.
- **Find Usages** and **Callers** (call hierarchy), from the [project index](/docs/intelligence/find-usages-and-hierarchies/).
- **Implementations** (overrides, implementing classes).
- **Related tests:** test files that mention the function, and the test file named after its
  file (`repo_test.dart`, `format.test.ts`, `test_db.py`).
- **Dependencies of this file**, in the [dependency graph](/docs/intelligence/dependency-graph/).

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
<kbd>o</kbd> step over / into / out, <kbd>s</kbd> Smart Step Into, <kbd>f</kbd> go from the frame, <kbd>r</kbd> restart,
<kbd>q</kbd> stop, <kbd>e</kbd> evaluate the selection, <kbd>v</kbd> the Run and Debug view.

## Coming next

- **Better inline values** next to the executing line.
- **AI-assisted debugging:** [Claude Code or Codex](/docs/ai/agents/) can read the paused program's call
  stack and variables through Vedik. Evaluating expressions runs code, so Vedik asks you before every
  evaluation an agent requests.
