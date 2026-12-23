---
title: Commands
description: Commands provided by Vanta.
sidebar:
  order: 2
---

All of these are in the command palette under **Vanta:** and can be bound to keys or called from
config with `editor.commands.execute(id)`.

| Id | Title | Description |
|---|---|---|
| `vanta.leader` | Leader Key (Which-Key) | Open the [leader popup](/docs/editing/leader-key/) |
| `vanta.listCommands` | List Vanta Commands | Pick and run any Vanta or config command |
| `vanta.syntax.expandSelection` | Expand Selection (Syntax) | [Structural selection](/docs/editing/structural-selection/): grow |
| `vanta.syntax.shrinkSelection` | Shrink Selection (Syntax) | Structural selection: shrink |
| `vanta.syntax.inspect` | Inspect Syntax Node at Cursor | Show the Tree-sitter node type and range at the cursor |
| `vanta.config.open` | Open Config | Open `~/.vanta/config.ts`, creating it with typings if needed |
| `vanta.config.reload` | Reload Config | Reload the config now |
| `vanta.config.showLog` | Show Config Log | Show the **Vanta Config** output (config logs and errors) |
| `vanta.vim.toggle` | Toggle Vim Mode | Turn [Vim mode](/docs/editing/hybrid-editing/) on or off (setting `vanta.vim.enabled`) |
| `vanta.hello` | Hello from Vanta | Installation check |

## Output channels

| Channel | Contents |
|---|---|
| **Vanta** | Core activation, syntax engine, command failures |
| **Vanta Config** | Config loading, `editor.log()` output, config errors and stack traces |
