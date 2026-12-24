---
title: Claude in Vanta
description: An AI agent that uses the same tools you do, grounded in the project index.
sidebar:
  order: 1
  badge:
    text: M6
    variant: note
---

<span class="status planned">Planned · M6</span>

Vanta's AI provider is **Claude**, by Anthropic. The design principle: **Claude works through the
same structured APIs that you and your config use**, not by poking at editor internals or only
reading files and running shell commands.

:::note[GitHub Copilot]
Code-OSS ships GitHub Copilot's chat and sign-in. Vanta turns them off by default: no sign-in
dialog, no Chat panel, no Copilot status items. To use Copilot anyway, set
`"chat.disableAIFeatures": false` in your settings.
:::

## Tools Claude gets

| Tool area | Examples |
|---|---|
| Editor | Read files, propose edits, run any command, read diagnostics |
| Project index | Find symbols, usages, implementations, callers, dependency impact |
| Syntax | Read the structure around the cursor: the enclosing function, class, widget |
| Debugger | Read the call stack and variables; evaluate expressions (with approval) |
| Terminal & tests | Run tests and read the results |

Because Claude can see the [project index](/docs/intelligence/project-index/), you can ask:

> *"What breaks if I change this interface? Include implementations, usages, dependent modules
> and tests, then propose a refactor."*

…and get an answer grounded in your actual codebase.

## Guardrails

- **Diff preview** before any edit is applied.
- **Approval** for risky actions: running commands, writing outside the workspace, evaluating
  debugger expressions.
- **Workspace-scoped permissions** that you control.
- **Audit log** of every tool call Claude makes.
- **Cancel** at any time.

## Setup (planned)

Bring your own Anthropic API key. Vanta stores it in your operating system's keychain, never in
plain text. The model is configurable in `vanta.config.ts`.
