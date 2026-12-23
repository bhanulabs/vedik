# ADR 0004: Hybrid editing and modal key precedence

- Status: Accepted
- Date: 2026-12-23

## Context

Vanta starts in traditional mode (zero learning curve), with Vim available as a real modal
engine. VSCodeVim, as an extension, has to override the `type` command and fight the keybinding
service, which causes input latency and conflicts. As a fork, we can do better.

## Decision

- Modes: `traditional` (default), `normal`, `insert`, `visual`, `visual-line`, `visual-block`,
  `command`, `operator-pending`. The current mode is a context key and drives `KeymapEngine`.
- **Dispatch order** for a key press in an editor with Vim enabled:
  1. **Passthrough list:** always handled by the workbench (`ctrl+p`, `ctrl+shift+p`,
     `ctrl+\``…), so a beginner never gets stuck. The list is configurable.
  2. `insert` / `traditional`: normal VS Code keybindings, plus Vanta keymaps for those modes.
  3. `normal` / `visual` / `operator-pending`: the Vanta `KeymapEngine` (user > plugin >
     default) resolves to a command or a pending sequence. Unmatched printable keys are swallowed,
     never inserted.
- Key dispatch runs **in the renderer, in-process**, through a small workbench patch on the
  keybinding/input path. Motions and operators run against the Monaco model as single undo
  transactions.
- Behaviour is specified by table-driven buffer tests (`hello world` + `ciw goodbye`), ideally
  checked against real Vim.
- Structural text objects (`af`, `ic`, `]f`) come from Tree-sitter `textobjects` queries (ADR 0005).

## Consequences

- One workbench patch (input path), recorded in `docs/fork-patches.md`.
- `KeymapEngine` must stay environment-neutral (no Node APIs), because it runs in the sandboxed
  renderer. Hooks, which are Node-only, run elsewhere.
