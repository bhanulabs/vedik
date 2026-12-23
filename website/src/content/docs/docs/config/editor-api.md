---
title: Editor API
description: Everything config code can ask the editor to do.
sidebar:
  order: 5
---

<span class="status available">Available</span> · API version 1

Commands and hooks receive an `editor` object. Every call travels to the editor over RPC, so
every method except `log` returns a `Promise`.

## `editor.commands`

| Method | Description |
|---|---|
| `execute<T>(id, ...args): Promise<T>` | Run any command: Vanta, workbench or extension. Rejects if it fails or doesn't exist |

## `editor.ui`

| Method | Description |
|---|---|
| `message(text)` | Information notification. Resolves immediately, without waiting for dismissal |
| `warning(text)` | Warning notification |
| `error(text)` | Error notification |
| `pick(items, { placeholder? })` | Quick pick. Resolves to the chosen string, or `undefined` |
| `input({ prompt?, value? })` | Input box. Resolves to the text, or `undefined` if cancelled |

## `editor.workspace`

| Method | Description |
|---|---|
| `folders(): Promise<string[]>` | Absolute paths of the open workspace folders |
| `activeFile()` | `{ path, languageId }` of the active editor, or `undefined` |

## `editor.terminal`

| Method | Description |
|---|---|
| `run(command, { name?, cwd? })` | Send a command to a terminal named `name` (default `Vanta`), creating it if needed |

## `editor.log(message)`

Write a line to the **Vanta Config** output channel (leader <kbd>v</kbd> <kbd>l</kbd>). It doesn't
return a promise.

## Node.js

Config code runs in a Node.js process, so `node:fs`, `node:child_process`, `fetch` and npm
packages (installed in `~/.vanta`) all work directly.

## Coming next

The API grows with each milestone. Planned additions include `editor.buffers` and
`editor.selections`, `editor.syntax` queries, `editor.motion.register` for custom Vim motions, `editor.index` (M2–M3) and `editor.debug`
(M4). See the [roadmap](/docs/project/roadmap/).
