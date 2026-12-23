# ADR 0002: The command registry is the single source of truth for actions

- Status: Accepted
- Date: 2026-12-23

## Context

Vanta's actions are triggered from keyboard, mouse, command palette, user config, plugins and
AI agents. If each caller implements actions separately, behaviour diverges, and agents can't do
what users can.

## Decision

- Every meaningful action is a **command** with a stable dotted id (`file.save`), a title, and
  `execute(context, args)`. See `@vanta/editor-api` and `@vanta/editor-core` `DefaultCommandRegistry`.
- Callers pass a `CommandSource` (`keyboard`, `palette`, `menu`, `config`, `plugin`, `agent`,
  `api`) and an `AbortSignal`. Commands may use the source for UX (e.g. agents get diff
  previews), but not to change semantics.
- Duplicate ids are an error, not a silent override. To override, unregister and register
  again, or rebind keys to another command.
- The registry emits `command.executed` / `command.failed` events, which power telemetry-free
  local history, "repeat last command" and the agent audit log.
- Bridge to VS Code: Vanta commands are mirrored into the workbench `CommandsRegistry` by the
  `vanta-core` built-in extension, so they show up in the palette and `keybindings.json`.

## Consequences

- Keymaps, menus and agent tools only reference command ids. There is no second action system.
- Command ids are public API and must be versioned and deprecated carefully.
