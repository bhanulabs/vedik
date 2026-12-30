---
title: AI agents
description: Claude Code or Codex, with Vedik's project index and debugger as tools.
sidebar:
  order: 1
---

<span class="status available">Available</span>

Vedik doesn't have a chat of its own. AI in Vedik is the agent you already use, **Claude Code** or **Codex**, installed from Open VSX like any other extension. Vedik adds what only the editor knows: its [project index](/docs/intelligence/project-index/) (every declaration, every use, the type hierarchy, the import graph), what you're looking at, and the debugger. The agent gets them as tools over MCP, the protocol agents use for tools, so it can find callers and work out what a change breaks from the index instead of searching text.

The agents keep their own sign-in (your Claude or ChatGPT plan, or an API key), their own permission prompts and their own diff views. Vedik sends nothing to Anthropic or OpenAI itself.

## Setting up

1. Press leader <kbd>a</kbd> <kbd>a</kbd>. If neither agent is installed, Vedik offers to install one: **Claude Code** (`anthropic.claude-code`) or **Codex** (`openai.chatgpt`). Sign in the way the agent asks.
2. Vedik asks once whether to **connect** the agent to the project index. Connecting adds a `vedik` MCP server to the agent's own settings: `~/.claude.json` for Claude Code, `~/.codex/config.toml` for Codex. Nothing else in those files changes.
3. Start a new conversation in the agent. It now has Vedik's tools, as `mcp__vedik__…` in Claude Code.

**AI: Connect Agents to the Project Index** and **AI: Disconnect Agents from the Project Index** do the same at any time. Disconnecting removes the `vedik` entry from both files.

With both agents installed, Vedik asks which one leader <kbd>a</kbd> should work with, and remembers it in the `vedik.ai.agent` setting (**AI: Choose Agent…**, leader <kbd>a</kbd> <kbd>c</kbd>).

## Leader keys

| Keys | What it does |
|---|---|
| <kbd>a</kbd> <kbd>a</kbd> | Open the agent |
| <kbd>a</kbd> <kbd>w</kbd> | **What breaks if I change this?** for the declaration at the cursor (also in the editor's right-click menu) |
| <kbd>a</kbd> <kbd>s</kbd> | Add the selection to the conversation |
| <kbd>a</kbd> <kbd>n</kbd> | New conversation |
| <kbd>a</kbd> <kbd>c</kbd> | Choose the agent |
| <kbd>a</kbd> <kbd>l</kbd> | Show the log of the agent's calls to Vedik |

**What breaks if I change this?** Put the cursor on a class, function or method and press leader <kbd>a</kbd> <kbd>w</kbd>. Claude Code opens a new conversation that starts with the question. Codex can't be handed a question by another extension, so Vedik opens Codex and puts the question on the clipboard to paste. The agent starts from Vedik's `analyze_impact`:

- the declaration, and other declarations that share its name;
- implementations and subclasses (transitively), or the members that override a method;
- every use, grouped by file, with the function or class each one is in;
- files that import its file, and the files that import those (three levels);
- tests that use it, import code that does, or are named after its file.

Then it reads the code that matters and proposes a refactor.

## The tools

| Tool | What it answers |
|---|---|
| `find_symbols` | Declarations by fuzzy or exact name, in the project and its indexed libraries |
| `find_usages` | Every use of an identifier, with its kind (call, read, write, type, import…) and the declaration it's in; unsaved editors included |
| `type_hierarchy`, `call_hierarchy` | Supertypes and subtypes; callers with their call sites |
| `dependencies` | A file's imports, resolved to project files, and the files that import it |
| `analyze_impact` | Everything that depends on a declaration (above) |
| `get_diagnostics` | Errors and warnings from language servers and linters |
| `editor_context` | The file, line, selection and enclosing declarations you're looking at; your open and unsaved files |
| `debug_state` | The paused program's call stack and variables |
| `debug_evaluate` | Evaluate an expression in the paused program. **Vedik asks you every time**, since it can run code with side effects |

All of them read. Agents edit files and run commands with their own tools, under their own permission settings. Usages are matched by name, not resolved by type, and the agent is told to say so when names are shared.

Every call is logged in the **Vedik: Agent Tool Calls** output (leader <kbd>a</kbd> <kbd>l</kbd>): which agent, which tool, what for, how long.

## How it works

The agent starts Vedik's bridge from its settings: Vedik's own executable running `agent-bridge.js` as Node, so nothing else needs installing. The bridge speaks MCP over stdio. It has no index of its own: each window of Vedik runs a small server on `127.0.0.1` with a random token, and announces it in `~/.vedik/run`. The bridge picks the window that has the agent's project folder open and forwards each call there. If Vedik isn't running, the tools say to open the project in Vedik.

:::note[GitHub Copilot]
Code-OSS ships GitHub Copilot's chat and sign-in. Vedik turns them off by default: no sign-in dialog, no Copilot status items. To use Copilot anyway, set `"chat.disableAIFeatures": false` in your settings.
:::
