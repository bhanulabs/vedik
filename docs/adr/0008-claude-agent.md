# ADR 0008: Claude agent: a hand-written tool loop over Vedik's own APIs

- Status: Superseded by [ADR 0010](0010-ai-agents-over-mcp.md) (2026-12-26): Vedik no longer has its own chat; Claude Code and Codex get its tools over MCP.
- Date: 2026-12-25
- Context: PLAN §4.8

## Context

M6 adds Claude as an agent in the editor. The plan asks for agent tools over the editor, the index and the debugger; approvals for risky actions; a diff before every edit; cancellation; an audit log of every tool call; and an answer to "what breaks if I change this?" that is grounded in the index. The model must be configurable in config.ts and the API key kept in the OS keychain.

## Decision

- **Package.** `packages/ai-engine` holds everything that doesn't need VS Code:
  - the loop (`Agent`);
  - the tools (`createTools`);
  - the context engine (`projectMap`, `systemPrompt`, `editorContextBlock`);
  - impact analysis (`analyzeImpact`);
  - the audit log;
  - a fake Messages API for tests.

  It reaches the editor through two interfaces, `EditorPort` and `IndexPort`. The extension implements them in `ai-port.ts`, and the unit tests implement them with a real index over a temp project.
- **Process.** The Anthropic TypeScript SDK runs in the extension host, a Node process separate from the renderer. The webview chat only renders and posts actions. A separate agent process would add an RPC layer for every tool call (all of which call back into the extension host) without isolating anything the extension host doesn't already isolate from the window.
- **The loop is hand-written,** a streaming manual loop over `client.beta.messages.stream`, not the SDK's tool runner. Approvals, diff previews, per-call audit entries, denial messages and cancellation mid-turn all sit between "Claude asked" and "the tool ran", which is the manual loop's job.
  - **Append-only history.** Every response is appended whole: thinking blocks, fallback blocks, everything. Nothing is ever edited, as preserved thinking requires.
  - **Cancelling** answers every pending call with a "cancelled" result, so the history stays valid for the next message.
- **The request:**
  - **Model and effort:** `claude-opus-5-6` by default, adaptive thinking with summarized display, and explicit effort (`medium` by default, configurable).
  - **Caching:** top-level `cache_control` for automatic caching.
  - **Fallbacks:** server-side `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`), and the chat says when a fallback model answered.
  - **Eager input streaming** on every tool, turned off behind a custom endpoint, because gateways may reject the field.
  - **Validation:** tool inputs are checked against each tool's JSON Schema before anything runs. Calls cut off by `max_tokens`, or in a refusal, never run.
- **Context engine.**
  - **System prompt:** built once per chat, so the cache prefix never changes within it. It holds the instructions, a project map from the index (folders, counts, the most imported files, cycles), config.ts `ai.instructions`, and the project's `CLAUDE.md` / `AGENTS.md`.
  - **Editor state:** the active file, line, selection, enclosing declarations and open or unsaved files go in each user message instead, after the cached prefix.
- **Tools and risk.** Every tool has a risk:
  - `read`: never asks;
  - `edit`: asks by default, configurable;
  - `run`: asks by default, configurable;
  - `debug`: debugger evaluation, which always asks and can't be allowed for the chat.

  Edits have a `prepare` step that computes the result and shows it as a diff (two virtual documents) before approval. The write then checks the file still matches what the diff was made from, applies one undoable `WorkspaceEdit`, and saves. Writes outside the workspace folders are refused outright, not asked about.
- **Impact analysis** combines what the index has:
  - declarations by exact name (narrowed by file and line);
  - the type hierarchy (transitive subtypes; for a member, same-named members in the owner's subtypes and supertypes);
  - name-based usages grouped by file, with the enclosing declaration;
  - importers to three levels from the import graph;
  - tests, by use, by importing a dependent, and by file name.

  It says when other declarations share the name, since usages aren't resolved by type.
- **Credentials:**
  - a key stored with **Set API Key**, in `SecretStorage` (the OS keychain);
  - otherwise whatever the SDK finds on its own: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or an `ant auth login` profile.

  Vedik never writes a key to disk itself.
- **Audit log:** JSON lines per day in the extension's global storage, kept 30 days, with one entry per tool call (input, risk, decision, result, time) and per request (model, usage, stop reason).

## Consequences

- **The exit criterion is testable without spending money.** `pnpm test:ai-acceptance` runs Vedik against a scripted fake Messages API. It checks both sides:
  - the editor: the diff, the approval, undo, the audit log;
  - what was sent: the system prompt, the editor context, index-grounded tool results, an append-only history.

  A real-model run is still worth doing by hand, since the fake only proves the plumbing.
- **Tools live in one place.** Config and plugins could get the same agent (`editor.ai`) later, through the same ports.
- **Long chats grow until the context limit.** Server-side compaction is the next step.
- **The webview chat is Vedik's own,** not Code-OSS's chat UI, which is tied to Copilot's setup flow.
