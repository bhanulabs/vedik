# ADR 0003: TypeScript configuration runs in an isolated, trusted runtime

- Status: Accepted
- Date: 2026-12-23

## Context

`vedik.config.ts` is the signature feature: users write code to define commands, keymaps,
hooks and layout. User code can loop forever, throw, or crash the process. Node's `vm` module
is not a security boundary.

## Decision

- Config lives in `~/.vedik/` (`config.ts` entry, with optional `keymaps.ts`, `commands.ts`,
  `hooks.ts`, `plugins.ts`) plus optional per-workspace `.vedik/config.ts`. Workspace config only
  runs in trusted workspaces, using Code-OSS Workspace Trust.
- The loader bundles with **esbuild**, validates against the config schema, then registers
  commands, keymaps and hooks in that order and publishes diagnostics with source locations.
- Config runs in a **dedicated Node process** connected by typed RPC. It never runs in the
  renderer or in the main extension host.
- User config is treated as **trusted code**: the user wrote it, much like `init.el`. We make
  no sandbox claims. Third-party plugins get the permission model instead (ADR 0007).
- **Recovery mode:** if config fails to load or the process crashes, Vedik starts with defaults
  and shows an error panel with a "fix and reload" flow. A broken config never makes the editor
  unusable.
- Hot reload on save: dispose everything the previous config registered, then load again.

## Consequences

- Config can't touch editor internals directly, only `editor-api`. That keeps the API honest.
- RPC adds latency to config-defined commands. That's acceptable for commands, but hot paths
  (key dispatch) stay in-process (ADR 0004).
