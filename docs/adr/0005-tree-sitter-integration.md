# ADR 0005: Reuse Code-OSS's built-in Tree-sitter (WASM)

- Status: Proposed (pending spike)
- Date: 2026-12-23

## Context

Tree-sitter is core to Vanta: structural text objects, syntax selection, folding, index
extraction and AI context. Code-OSS 1.151.1 already depends on `@vscode/tree-sitter-wasm` and has
`ITreeSitterLibraryService`-style services in `src/vs/editor/common/services/treeSitter` and
`src/vs/workbench/services/treeSitter/browser`, used today for highlighting and terminal command
parsing. Native tree-sitter bindings would need rebuilding for Electron and would hit Windows
Smart App Control in dev.

## Decision (proposed)

- Use the built-in WASM Tree-sitter services in the renderer for **open documents** (incremental
  parse on model change).
- Use `web-tree-sitter` + grammar `.wasm` files in the **indexer utility process** for files that
  aren't open. Same queries, different host.
- Grammars missing from `@vscode/tree-sitter-wasm` (very likely Dart) ship as Vanta grammar
  packages with versioned query packs: highlights, textobjects, folds, locals, injections.
- Never use native tree-sitter bindings.

## Spike to confirm

1. Which grammars `@vscode/tree-sitter-wasm` 0.3.x bundles, and whether its runtime can load an
   external `.wasm` grammar (Dart).
2. Whether the workbench service exposes trees/queries to a built-in extension, or needs a small
   API patch.
3. Parse and incremental-edit timings on a large Dart file.

## Consequences

- No duplicate parser for open files; we stay aligned with upstream.
- Indexer and renderer must pin the same tree-sitter ABI version.
