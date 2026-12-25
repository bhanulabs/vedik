---
title: Claude in Vedik
description: An AI agent that uses the same tools you do, grounded in the project index.
sidebar:
  order: 1
  badge:
    text: M6
    variant: note
---

<span class="status available">Available</span>

Vedik's AI is **Claude**, by Anthropic. Claude works through the same structured APIs that you and your config use: the [project index](/docs/intelligence/project-index/) (every declaration, every use, the type hierarchy, the import graph), the editor, the debugger. It doesn't just read files and run shell commands. You approve what changes anything.

:::note[GitHub Copilot]
Code-OSS ships GitHub Copilot's chat and sign-in. Vedik turns them off by default: no sign-in dialog, no Copilot status items. To use Copilot anyway, set `"chat.disableAIFeatures": false` in your settings.
:::

## Setting up

Claude needs access to the Anthropic API, billed to your Claude Console organization (not to a claude.ai plan). Any one of these works:

- **Sign in with the `ant` CLI**: `ant auth login` (opens the Claude Console in your browser; no key to copy). Install it from the [ant CLI quickstart](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart).
- **Claude: Set API Key…** in the command palette, with a key from the [Claude Console](https://platform.claude.com/). Vedik keeps it in your operating system's keychain, never in a file.
- **`ANTHROPIC_API_KEY`** in the environment Vedik starts from.

A key stored with **Set API Key** wins over the other two. **Claude: Remove API Key** deletes it.

## Asking Claude

Open the chat with leader <kbd>a</kbd> <kbd>a</kbd> (**Claude: Open Chat**). It lives in the secondary side bar. Each message carries what you're looking at: the file, the cursor line, the selection, the declarations around the cursor and your open files. So "why is this slow?" means what you'd expect.

**What breaks if I change this?** Put the cursor on a class, function or method and press leader <kbd>a</kbd> <kbd>w</kbd> (or right-click, **Claude: What Breaks If I Change This?**). Claude starts from an impact analysis out of the index:

- the declaration, and other declarations that share its name;
- implementations and subclasses (transitively), or the members that override a method;
- every use, grouped by file, with the function or class each one is in;
- files that import its file, and the files that import those (three levels);
- tests that use it, import code that does, or are named after its file.

Then it reads the code that matters and answers with locations you can click, and proposes a refactor.

Usages come from the index by name, not resolved by type, and Claude is told to say so when names are shared.

## Tools Claude gets

| Tool | What it does | Asks first? |
|---|---|---|
| `editor_context`, `read_file`, `find_files`, `search_text` | What you're editing; files (unsaved changes included); text search | No |
| `find_symbols`, `find_usages`, `type_hierarchy`, `call_hierarchy`, `dependencies`, `analyze_impact` | The project index | No |
| `get_diagnostics` | Errors and warnings from language servers and linters | No |
| `edit_file`, `create_file` | Change or create files in the workspace | **Yes, with a diff** |
| `list_commands`, `run_command` | Find and run editor commands | Running asks |
| `run_shell` | Run a command in a workspace folder (tests, builds, git) | **Yes, showing the command** |
| `debug_state` | The paused program's call stack and variables | No |
| `debug_evaluate` | Evaluate an expression in the paused program | **Always** |

## Guardrails

- **A diff before every edit.** The proposed change opens in a diff editor, and the chat shows **Apply**, **Apply all edits in this chat** and **Reject**. Applied edits are saved and can be undone like your own. If the file changes after the diff was made, the edit is refused.
- **Approval for commands and the shell.** You see the exact command first. **Allow for this chat** stops asking for that tool until you start a new chat.
- **Debugger evaluation asks every time.** It can run code with side effects, so it has no "allow for this chat".
- **Only the workspace.** Claude can't change files outside the open folders. It can read library code the index knows (Dart packages, a Python venv, `node_modules`).
- **Tell Claude why.** When you deny a call, you can type what to do instead; Claude gets your words.
- **Audit log.** Every tool call (input, your decision, result, time) and every request (model, token usage) is written to a JSON-lines file per day, kept 30 days. Open it with **Claude: Show Audit Log** (leader <kbd>a</kbd> <kbd>l</kbd>) or **Log** in the chat.
- **Stop at any time.** **Stop** in the chat (or **Claude: Stop**) ends the turn. A call waiting for your approval is cancelled, not run.

## Configuring Claude

In `config.ts`:

```ts
export default defineConfig({
	ai: {
		model: 'claude-opus-5-6', // the default
		effort: 'medium',         // low, medium (default), high, xhigh, max
		maxTokens: 128000,        // output limit per response
		approvals: {
			edit: 'ask',            // or 'allow': apply edits without asking (you still see them in the chat)
			run: 'ask',             // or 'allow': run commands and shell commands without asking
		},
		instructions: 'We use Riverpod 3 and go_router. Tests live next to the code.',
	},
});
```

Changes apply to the next chat. The settings `vedik.ai.model` and `vedik.ai.effort` do the same without code; config.ts wins.

Claude also reads a `CLAUDE.md` (or `AGENTS.md`) at the root of each workspace folder, so project conventions can live with the project.

**Models and data retention.** Claude Opus 5.6, the default, requires your Anthropic organization to keep data for 30 days. Under zero data retention, set `model: 'claude-opus-5-5'`. Any model id from the [models overview](https://platform.claude.com/docs/en/about-claude/models) works.

**Declined requests.** If the model declines a request for policy reasons, the API retries it on its default fallback model, and the chat says which model answered.

**Gateways.** To send requests through your organization's gateway, set `vedik.ai.baseUrl` (or `ANTHROPIC_BASE_URL`).

## How it works

The agent loop, the tools and the context engine are in `packages/ai-engine`, and the Anthropic TypeScript SDK runs in the extension host process, never in the window. Each chat sends a system prompt built once from a map of your project (folders, size, the most imported files, import cycles) and its instructions, so the prompt cache serves it on every later request; the chat footer shows how many input tokens came from the cache. See [ADR 0008](https://github.com/bhanulabs/vedik/blob/main/docs/adr/0008-claude-agent.md) for the design.

## Coming next

- Claude in your config and plugins (`editor.ai`), and custom tools from config.
- Long chats that summarize their earlier parts instead of growing until the context limit.
- Inline edits and completions in the editor.
