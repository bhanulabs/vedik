---
title: Debugging
description: Full DAP debugging today; JetBrains-style workflows next.
sidebar:
  order: 1
---

<span class="status available">Debugger: available</span>
<span class="status planned">Vanta debug API & extras: planned · M4</span>

## Today

Vanta includes Code-OSS's complete debugger, built on the **Debug Adapter Protocol (DAP)**:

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

## Coming in M4

- **Debug configs in TypeScript.** Define launch configurations in `vanta.config.ts`, merged
  with `launch.json`:

  ```ts
  debug: {
  	configurations: [
  		{ name: 'API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--reload'] },
  	],
  },
  ```

- **`editor.debug` API.** Script debugging from config and plugins: `start`, `stepOver`,
  `breakpoints.add`, `callStack.get`, `variables.get`…
- **Smart Step Into.** When a line has several calls (`repo.fetch(parse(id))`), pick which one to
  step into. Tree-sitter finds the calls; DAP `stepInTargets` does the stepping.
- **Better inline values** next to the executing line.
- **Stack frame → project index.** From any frame, jump to the declaration, usages,
  implementations and related tests.
- **AI-assisted debugging** with [Claude](/docs/ai/claude-agent/). Evaluating expressions runs code, so
  every evaluation Claude requests needs your explicit approval.
