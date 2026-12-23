# Vendored grammars

Grammars that have no compatible prebuilt WASM on npm are built here and committed.
TypeScript/TSX and Python come from their official npm packages instead (see `package.json`).

| File | Source | Commit | Built with | SHA-256 |
|---|---|---|---|---|
| `tree-sitter-dart.wasm` | https://github.com/UserNobody14/tree-sitter-dart | `0038280b774b65c1b89ba7fec50624d8baed9fe1` | `tree-sitter` CLI 0.27.3 (`build --wasm`) | `a8e5e92436fcc62e829b5f52062ae51c8e958805bfa0897b3b90320146bada34` |

License: `LICENSE.tree-sitter-dart` (MIT-style, © UserNobody14 and others).

## Rebuilding

```powershell
git clone https://github.com/UserNobody14/tree-sitter-dart.git
cd tree-sitter-dart
git checkout <commit>
npx tree-sitter-cli@0.27.3 build --wasm -o tree-sitter-dart.wasm .
```

The first build downloads the WASI SDK and binaryen (~700 MB) to `%LOCALAPPDATA%\tree-sitter`.
Grammar ABI must be supported by the pinned `web-tree-sitter` version. Run the syntax-engine
tests after updating.
