# ADR 0006: Project index (structural pass)

- Status: Accepted (M2)
- Context: PLAN §4.4

## Decision

`packages/code-intelligence` implements the structural pass of the JetBrains-style index:

1. **Process model.** The index runs in its own Node process, forked from the extension host with
   `ELECTRON_RUN_AS_NODE` (same pattern as the config runtime, ADR 0003). Inside it, a pool of
   `worker_threads` (cores − 1, max 8) reads, hashes, parses and extracts. The main thread of the
   index process only writes SQLite, resolves imports and answers queries. The UI thread and
   the extension host do no indexing work.
2. **Storage: `node:sqlite`.** Vedik's Electron ships Node 24 with SQLite 3.5x, FTS5 and the
   trigram tokenizer built in. Using it means no native module to rebuild per Electron version or
   platform. WAL, `synchronous=NORMAL`, 64 MiB page cache.
3. **Search = candidates in SQL, ranking in JS.** Symbol candidates come from a name prefix
   (B-tree, `NOCASE`), word initials (`initials` column: `UserRepository` → `ur`) and substring
   (FTS5 trigram, ≥ 3 chars). Ranking is our own fuzzy scorer (`fuzzy.ts`: dynamic programming
   over word starts, camelCase humps, runs and gaps) plus kind and generated-code adjustments. File
   paths are kept in memory and scored directly.
4. **Bulk mode for cold indexes.** When a scan queues ≥ 1000 files, the name/initials indexes and
   FTS triggers are dropped, rows are appended, and the structures are rebuilt once at the end
   (`'rebuild'`). A `bulk` flag in `index_metadata` makes an interrupted load rebuild on next
   open. Measured on the VS Code sources (15k files, 363k symbols): 101 s → 41 s (workers) →
   14 s (pipelining + bulk). A warm rescan takes 1.3 s.
5. **Change detection.** A scan compares size + mtime with the stored row. Only changed files are
   read, and only files whose content hash (SHA-1) changed are re-parsed. File events from the
   workbench watcher are debounced (150 ms) and sent in batches. `.gitignore` files at every
   level are honored (the `ignore` package) on scan and on events.
6. **Search Everywhere UI** is a `QuickPick` in which every item is `alwaysShow` and the
   proposed `sortByLabel` is `false` (`enabledApiProposals: quickPickSortByLabel`). The workbench
   then neither hides nor re-sorts our ranked items, keeps our separators, and still highlights
   label matches. `matchOnLabel` can't be set from extensions in this Code-OSS version.

## Deviations from PLAN §4.4 (for now)

- The priority queue uses three of its four levels: 0 active editor, 1 file events, 3 scan. "Imports of the active
  file" and "recent files" priorities are not wired yet.
- No dirty-buffer overlay: queries see saved content.
- `stable_id` = hash(path, kind, container, name). Move reconciliation comes with references (M3).
- Tables `symbol_refs`, `symbol_relationships`, `file_content_fts`, `diagnostics` and the
  `confidence` column arrive with references and the semantic pass (M3).

## Consequences

- Requires a Node with `node:sqlite` (Node ≥ 22.13 / Electron with Node 24). Tests run on the
  same Node via fnm.
- The index process and workers ship as ESM bundles (`dist/index-host.mjs`,
  `dist/index-worker.mjs`) because they use top-level `await`.
