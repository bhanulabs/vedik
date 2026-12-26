# ADR 0001: Build on a thin Code-OSS fork

- Status: Accepted
- Date: 2026-12-23

## Context

Vedik needs a full IDE workbench (editor, terminal, SCM, debugger, extension host) and wants
VS Code extension compatibility eventually. Rebuilding that is years of work and gives no
differentiation. Cursor, Windsurf and Antigravity all fork Code-OSS for the same reason. The
risk is that a fork drifts from upstream and becomes too costly to merge.

## Decision

- Include `microsoft/vscode` as the `code-oss/` git submodule, pinned to a **release tag**
  (currently 1.151.1), moved monthly as `docs/UPSTREAM.md` describes.
- Vedik features live **outside** `code-oss/`: in `packages/` (engines) and `extensions/`
  (built-in extensions that host them). We patch `code-oss/src/**` only when no extension point
  exists.
- Every in-tree change is listed in `docs/fork-patches.md`. Generated changes, such as
  `product.json` from `product/product.json` via `scripts/apply-product.mjs`, are reapplied by
  script and never edited by hand.
- Merge upstream monthly. CI builds against upstream `main` weekly to catch breakage early.
- Use Open VSX as the extension gallery. Microsoft's Marketplace terms exclude forks.

## Consequences

- Upstream updates are usually a tag bump plus re-running the scripts.
- Some features need workbench internals (e.g. modal key dispatch, ADR 0004). Those patches
  must stay small and be justified in the patch list.
- Microsoft-only extensions (Pylance, MS C/C++, Remote-SSH, Live Share) are unavailable. We
  document alternatives such as basedpyright and clangd.
