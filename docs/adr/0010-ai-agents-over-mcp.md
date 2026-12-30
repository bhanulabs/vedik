# ADR 0010: AI through Claude Code and Codex, with Vedik's index over MCP

- Status: Accepted
- Date: 2026-12-26
- Context: PLAN §4.8. Supersedes ADR 0008.
- Supersedes: [ADR 0008](0008-claude-agent.md)

## Context

M6 built a Claude chat into Vedik (ADR 0008): its own agent loop over the Anthropic SDK, tools for files, commands, the shell, the index and the debugger, approvals with diff previews, an audit log, and an API key or `ant` sign-in.

Meanwhile Claude Code (`anthropic.claude-code`) and Codex (`openai.chatgpt`) are both on Open VSX, updated weekly, and work with the Claude or ChatGPT plan people already pay for. Keeping up with them would mean maintaining the agent loop, context handling, permissions and history ourselves, and charging users per token for something worse. People also want to pick their agent.

What the agents can't get anywhere else is what Vedik knows: the Tree-sitter and SQLite project index (usages, hierarchies, import graph, impact analysis), what the user is looking at, and the paused debugger. Both agents support MCP for extra tools.

## Decision

1. **No chat in Vedik.** The chat view, the agent loop, the Anthropic SDK, credentials, the audit log and the `ai` section of `config.ts` are removed.
2. **Vedik's tools go to the agents over MCP.** `@vedik/agent-tools` keeps the read-only tools: `find_symbols`, `find_usages`, `type_hierarchy`, `call_hierarchy`, `dependencies`, `analyze_impact`, `get_diagnostics`, `editor_context`, `debug_state`, `debug_evaluate`. Tools that edit files or run commands are gone: the agents have their own, under their own permissions.
3. **A stdio bridge, run by Vedik's own executable.** The agent starts `dist/agent-bridge.js` with `ELECTRON_RUN_AS_NODE=1`, so users install nothing. The bridge holds no index: each Vedik window runs an HTTP server on `127.0.0.1` with a random token, announces it in `~/.vedik/run/<pid>.json`, and the bridge forwards each call to the window whose folder contains the agent's working folder (deepest match, then most recently focused). The bridge's tool list is built in, so the agent sees the tools even when Vedik isn't open; calls then say to open the project.
4. **Registration with consent.** Vedik asks once, then adds a `vedik` server to `~/.claude.json` (`mcpServers`, user scope; `CLAUDE_CONFIG_DIR` honored) and `~/.codex/config.toml` (`[mcp_servers.vedik]`; `CODEX_HOME` honored), only for agents that are installed or already have a settings file. Edits are text-preserving and written only when the entry changed. **AI: Disconnect Agents** removes them.
5. **Debugger evaluation still asks in Vedik**, every time, because it runs code.
6. **`<leader> a` drives the agent's extension**: open it (`claude-vscode.editor.openLast`, `chatgpt.openSidebar`), new conversation, add the selection, and **What breaks if I change this?**, which Claude Code receives as the opening prompt of a new conversation (`claude-vscode.editor.open` takes one). Codex's commands take no prompt, so Vedik puts the question on the clipboard. `vedik.ai.agent` picks the agent when both are installed.

## Consequences

- Vedik no longer bills anything or holds API keys, and AI quality follows the agents' releases.
- Vedik's own guardrails (diff before every edit, approval of shell commands, the audit log) give way to the agents' permission systems. Vedik logs each call to its tools in the **Vedik: Agent Tool Calls** output.
- Writing into other tools' settings files is a coupling: if Claude Code or Codex move their MCP settings, registration needs updating. Both formats are documented and stable; `test:agents-acceptance` checks them, and `claude mcp list` reports the bridge as connected.
- `@vedik/ai-engine` became `@vedik/agent-tools`; `test:ai-acceptance` became `test:agents-acceptance` (it installs Claude Code from Open VSX and checks that it opens with the question).
