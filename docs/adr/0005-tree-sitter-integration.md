# ADR 0005: Tree-sitter via web-tree-sitter in Vanta's own processes

- Status: Accepted (spike done 2026-12-23)
- Date: 2026-12-23

## Context

Tree-sitter is core to Vanta: structural text objects, syntax selection, folding, index
extraction and AI context. We first proposed reusing Code-OSS's built-in Tree-sitter. The spike
found:

- Code-OSS 1.151.1 bundles `@vscode/tree-sitter-wasm` 0.3.1 with 16 grammars (TS, TSX, JS,
  Python, Go, Rust, Java, C#, C++, …) but **no Dart**.
- Its `TreeSitterLibraryService` loads grammars only from a fixed app path
  (`@vscode/tree-sitter-wasm/wasm/tree-sitter-<id>.wasm`) and is **not exposed to extensions**.
  Using it would need workbench patches just to add a language.
- Prebuilt community grammars (`tree-sitter-wasms` 0.1.13) use an old WASM dylink format that
  `web-tree-sitter` 0.27 refuses to load.
- With `tree-sitter` CLI 0.27.3, `tree-sitter build --wasm` builds the Dart grammar
  (UserNobody14/tree-sitter-dart @ `0038280`, ABI 15). It loads in `web-tree-sitter` 0.27.3 along
  with the official `tree-sitter-typescript` 0.23.2 (ABI 14) and `tree-sitter-python` 0.25.0
  (ABI 15) WASM files.
- Performance: a full parse of 459k characters of Dart took 157 ms; an incremental reparse after a
  one-character edit took 1.5 ms.

## Decision

- `@vanta/syntax-engine` uses **`web-tree-sitter` 0.27.x** and runs in Node processes we control:
  the extension host for open documents, and later the indexer utility process. It never runs in
  the renderer.
- Grammars:
  - TypeScript/TSX and Python come from the official npm packages (prebuilt WASM).
  - Dart is built by us from a pinned commit and committed to
    `packages/syntax-engine/grammars/`, with provenance in `grammars/README.md`.
- The engine receives WASM file locations from its host, so it works both unbundled (tests) and
  bundled (the extension copies WASM files into `dist/grammars`).
- Language quirks live in per-language adapters. For example, Dart's `method_signature` +
  `function_body` siblings are joined into one "function" range.
- Never use native tree-sitter bindings: Electron ABI rebuilds, and Windows application control.

## Consequences

- We maintain grammar builds (a one-time ~700 MB WASI toolchain download for the tree-sitter CLI
  on build machines). CI will rebuild and verify committed grammars.
- Code-OSS's built-in Tree-sitter highlighting continues independently. We don't depend on it.
- Open documents are parsed in the extension host. M2's modal engine (renderer) will ask for
  structural ranges over RPC, or move its parser into a worker. To be decided in the M2 ADR.
