# Vedik — Technical Architecture & Implementation Plan

> **Familiar by default. Powerful by design.**
> A programmable development environment: Emacs-style programmability (in TypeScript), Vim-style
> modal editing, JetBrains-style project intelligence and debugging, and VS Code extension
> compatibility. It is built on Code-OSS.

**Two principles that drive every decision**

1. *Vedik is a programmable platform whose default application happens to be a code editor.*
   Keyboard, mouse, config scripts, plugins and AI agents all go through **one** command system.
2. *Vedik understands the whole project, not just the open file.*

---

## 1. Decisions (locked)

| Area | Decision |
|---|---|
| Foundation | Code-OSS (`microsoft/vscode`, MIT), tracked fork |
| UI / text editor | Existing VS Code workbench + Monaco text model (no new text buffer) |
| Language / runtime | TypeScript on Electron |
| Editing | **Hybrid:** traditional by default, Vim engine opt-in (per workspace/language) |
| Learning curve | Progressive: Beginner (Ctrl+S/Ctrl+P) → Power (Vim, leader key) → Advanced (TS config, plugins) |
| Syntax | Tree-sitter, a core capability shared by the editing, indexing, plugin and AI layers |
| Semantics | LSP (+ compiler/build integrations) as the source of truth |
| Project index | Custom incremental indexer, SQLite + FTS5, behind an `IndexStore` interface |
| Debugging | Reuse Code-OSS DAP and debug UI; add the Vedik API and JetBrains-style workflows |
| Configuration | `vedik.config.ts` (`defineConfig`), loaded with esbuild, in an isolated process |
| Plugins | Native Vedik plugins (permissioned) + VS Code extensions via the existing extension host |
| VS Code compatibility | *Eventual*: keep what Code-OSS gives, measure by tiers, never promise 100% |
| AI | Agents use the same structured APIs as humans: approvals, audit log, diff preview |
| Background work | Utility processes / workers; never the renderer |

## 2. Corrections and risks to the ChatGPT design

1. **Code-OSS already ships Tree-sitter.** Recent VS Code versions bundle `@vscode/tree-sitter-wasm`
   and have built-in tree-sitter infrastructure (used for highlighting). In Phase 0, audit what the
   pinned tag contains and **build on it** instead of adding a second parser stack. If it falls
   short, use `web-tree-sitter` (WASM). Avoid native tree-sitter bindings, which need rebuilding for
   Electron's ABI.
2. **The fork is a real advantage for Vim.** VSCodeVim has to intercept the `type` command, which
   causes the well-known latency and conflict issues. Inside the fork, the modal engine can hook the
   keybinding/input dispatch directly, with an explicit precedence model. Study VSCodeVim's motion
   and operator logic, not its input plumbing.
3. **SQL bug in the draft:** `references` is a reserved keyword. Name the table `symbol_refs`.
4. **Marketplace.** Microsoft's terms don't let forks use the VS Code Marketplace. Use **Open VSX**
   through a configurable gallery. Pylance, MS C/C++, Remote-SSH and Live Share won't be available.
   Plan for basedpyright (Python), clangd, and the Dart/Flutter extension, which *is* on Open VSX.
5. **SQLite in Electron.** `better-sqlite3` needs an Electron rebuild, and `node:sqlite` depends on
   Electron's Node version. Spike both in Phase 0.
6. **Config is not a sandbox.** Node's `vm` is not a security boundary. User config is *trusted*
   code that runs in its own process. Third-party plugins get permissions and, later, real isolation.
7. **The name.** Vedik Inc. is a well-known security and compliance company. That's a trademark
   risk. Keep the name in `product.json` plus one constants module so a rename is cheap.
8. **Windows Smart App Control blocks dev builds.** With SAC enforcing, Windows refuses to load
   unsigned native `.node` modules ("An Application Control policy has blocked this file"). Code-OSS
   dev builds compile many of them (node-pty, spdlog, watchers, sqlite). Contributors need SAC off,
   or must build in WSL2 or a VM. Vedik's own packages avoid native modules (WASM Rollup in tests).
   Signed release builds are not affected.
9. **The sprint plan assumed macOS.** You're on Windows, so Phase 0 below uses Windows prerequisites.
10. **The roadmaps in the chat conflict.** The MVP table makes Vim mode and JS config *required*,
   while the later roadmap pushes Vim to Phase 6 and plugins to Phase 8. Section 6 reconciles them
   into **parallel tracks**, so you get an editor you can use daily early and the intelligence work
   doesn't block it.

## 3. Architecture

```
┌────────────────────── Code-OSS Workbench (UI, Monaco) ──────────────────────┐
│ Editor · Search Everywhere · Find Usages · Hierarchies · Debug views · Agent │
└──────────────────────────────▲──────────────────────────────────────────────┘
                               │  editor-api  (versioned, independent of `vscode`)
┌──────────────────────────────┴──────────────────────────────────────────────┐
│ PROGRAMMABLE ENVIRONMENT (editor-core)                                       │
│ Commands · Keymaps · Events · Hooks · State · Config runtime                 │
└──┬───────────┬──────────────┬───────────────┬─────────────┬────────────┬────┘
   │           │              │               │             │            │
┌──▼─────┐ ┌───▼────────┐ ┌───▼───────────┐ ┌─▼──────────┐ ┌▼──────────┐ ┌▼─────────┐
│modal-  │ │syntax-     │ │code-          │ │language-   │ │debug-     │ │plugin-   │
│engine  │ │engine      │▶│intelligence   │◀│engine (LSP)│ │engine     │ │runtime   │
│(Vim)   │ │(tree-sitter│ │(index,SQLite, │ │diagnostics │ │(DAP facade│ │native +  │
└────────┘ └────────────┘ │ graphs,search)│ │refactoring │ └───────────┘ │VS Code   │
                          └──────┬────────┘ └────────────┘               └──────────┘
                          ┌──────▼──────────────────────────────┐
                          │ agent-tools: MCP for Claude Code/Codex│
                          └─────────────────────────────────────┘
Platform services (Code-OSS): files · terminal/PTY · git · extension host · IPC
```

**Rules**
- Engines never import Monaco or workbench UI. They depend only on `editor-api` interfaces, so
  you can test them headless in Node.
- Every action is a **command**. Keyboard, palette, config, plugin and agent are just callers.
- Fork patches to `src/vs/**` stay minimal and are each recorded in `docs/fork-patches.md`.
  Features go into built-in extensions or contributions wherever possible.

### Repository layout

```
vedik/
├── code-oss/                    # microsoft/vscode at a pinned release tag (submodule/subtree)
├── product/                     # product.json overlay, branding, icons, build scripts
├── packages/                    # pnpm workspace; extract to npm only when needed
│   ├── editor-api/              # public types: commands, keymaps, events, hooks, syntax, index, debug
│   ├── editor-core/             # command registry, event bus, hooks, keymap engine, config runtime
│   ├── modal-engine/            # modes, key parser, motions, operators, text objects, registers, macros, repeat
│   ├── syntax-engine/           # parser manager, document sync, queries (highlights/textobjects/folds/locals/injections), structural ops
│   ├── code-intelligence/       # indexer, storage, file/symbol/ref indexes, graphs, search engine
│   ├── language-engine/         # LSP glue, diagnostics, refactoring, language adapters (TS, Dart, Python…)
│   ├── debug-engine/            # Vedik debug API over IDebugService, Smart Step Into, index links
│   ├── plugin-runtime/          # manifests, lifecycle, permissions
│   └── agent-tools/             # index tools for AI agents over MCP, impact analysis, the bridge
├── extensions/                  # built-in extensions hosting the packages in the workbench
├── tests/ {integration, e2e, performance, compatibility}
└── docs/ {PLAN.md, adr/, architecture/, fork-patches.md}
```

## 4. Subsystem designs

### 4.1 Programmable environment (`editor-core`), the core of the product

Five primitives, all typed:

| Primitive | Example | Contract |
|---|---|---|
| **Commands** | `editor.saveAll` | Stable id, typed args, `execute(ctx, args)`; the only way to perform an action |
| **Keymaps** | `"SPC f s" → file.save` | First-class objects: sequences, leader, mode/context conditions, precedence, discovery (which-key popup) |
| **Events** | `workspace.opened` | Typed and async; subscribers can't block the editor |
| **Hooks** | `beforeFileSave` | Ordered, cancellable only if declared, error-isolated, with timeouts and reentrancy guards |
| **State** | mode, buffer, selection, pane | Read-only snapshots + change events |

Public surface: `editor.{commands,keymaps,events,hooks,workspace,buffers,windows,syntax,index,language,debug,ui,terminal,plugins}`.
It is versioned with semver, independently of `vscode`.

**Config runtime:** `~/.vedik/config.ts` (plus `keymaps.ts`, `commands.ts`, `hooks.ts`, `plugins.ts`).
Lifecycle: locate → esbuild bundle → validate (schema) → register commands, keymaps and hooks →
activate plugins → publish diagnostics with source locations → hot-reload on change. Config runs
in its **own process over typed RPC**. A crashing config drops you into **recovery mode** (defaults
+ an error panel). It never leaves you with an unusable editor.

**Shareable workspace configs** (later): publishable presets such as "Flutter", "FastAPI" and
"Minimal writing" that bundle keymaps, commands, layout and plugins.

### 4.2 Hybrid modal engine (`modal-engine`)

`Keyboard → Input dispatcher (active mode + keymap precedence) → Traditional | Modal parser → commands/edits → Monaco model`

- Modes: Normal, Insert, Visual (char/line/block), Command-line, Operator-pending.
- Grammar: `[count][register][operator][count][motion|text-object]`, with repeat (`.`), macros and registers.
- **Structural text objects and motions from Tree-sitter:** `af/if` (function), `ac/ic` (class),
  `aa/ia` (argument), `]f [f ]c [c`. They are language-independent and driven by `textobjects` queries.
- Users can register custom motions and operators from config (`editor.motion.register(...)`).
- Precedence: Insert mode → normal VS Code keybindings. Normal/Visual → modal engine first, with
  an explicit passthrough list (`Ctrl+P`, `Ctrl+Shift+P`, etc.) so beginners never get stuck.
- Status-bar mode toggle. Off by default, with a per-workspace/per-language setting.

### 4.3 Syntax engine (`syntax-engine`)

- Parsers run off the UI thread, one cached tree per document, kept current with incremental
  edits from Monaco change events.
- Query packs per language: highlights, textobjects, folds, locals, injections. They are
  versioned and validated in CI.
- Features: expand/shrink selection by node, structural folding, sticky scope and breadcrumbs,
  structural text objects, AST-aware AI context.
- API: `editor.syntax.getNodeAtCursor()`, `findNodes({type})`, `selectParent({type})`, `query({language, query})`.
- First grammars: TypeScript/TSX, JavaScript, **Dart**, **Python**, JSON, YAML (pubspec), Markdown.
- Rule: tree-sitter never pretends to be a compiler. Its results are structural and approximate.

### 4.4 Code intelligence (`code-intelligence`), JetBrains-style indexing

**Pipeline** (utility process):
```
FS watcher → discovery/filter (.gitignore, excludes, binary, language, symlinks, multi-root)
→ STRUCTURAL pass: tree-sitter → symbols, imports, call sites, extends/implements   (fast, approximate)
→ SEMANTIC pass:   LSP/compiler → resolved refs, types, overrides, hierarchy        (slow, authoritative)
→ SQLite (one transaction per file) → "index.updated" event
```
- Incremental: a content hash per file. An edit re-parses one file, diffs its symbols and refs, and
  re-resolves only its dependents. A 50k-file repo is never fully re-indexed.
- Priority queue: P0 active file → P1 its imports → P2 recent files → P3 the rest → P4 semantic →
  P5 relationship enrichment. Throttles while you type; cancellable; checkpointed; resumes after a crash.
- **Dirty-buffer overlay:** queries merge unsaved buffers over the on-disk index.
- Default excludes: `node_modules`, `.git`, `dist`, `build`, `.dart_tool`, `target`, `__pycache__`,
  `.venv`, and generated files (`*.g.dart`, `*.freezed.dart` are indexed but marked *generated*).

**Schema (v1):** `files`, `symbols`, `symbol_refs`, `dependencies`, `symbol_relationships`,
`symbols_fts`, `file_content_fts`, `project_roots`, `index_metadata`, `diagnostics`. Additions:
- `symbols.stable_id`: a hash of (uri, language, qualified name, declaration kind), reconciled when a
  declaration moves.
- A `source` column (`syntax` | `semantic` | `user`) on every fact. Semantic facts win, and syntax
  facts never overwrite them.
- A `confidence` column (`approximate` | `resolved`) on refs, call edges and hierarchy edges, shown in the UI.
- B-tree indexes on `symbols(name)`, `symbols(file_id)`, `symbol_refs(symbol_name)`, `symbol_refs(file_id)`.

**Features it powers:** Go to File/Class/Symbol · **Search Everywhere** (files, symbols, commands,
actions, recent; ranked and categorized) · **Find Usages** (kind, container, preview, resolved vs.
approximate) · Call Hierarchy · Type Hierarchy · Dependency viewer · cycle, unused-code and
architecture-violation detection · AI context and impact analysis.

**Language adapters** (ordered by your stack): TypeScript (tsconfig, tsserver), **Dart/Flutter**
(pubspec, `part`/`part of`, exports, build_runner output, analysis_options, Riverpod providers as
symbols later), **Python** (pyproject, venv, basedpyright/pylsp),
then Go, Rust, Java/Kotlin.

### 4.5 Language engine (`language-engine`)

Reuses Code-OSS LSP integrations through extensions (Dart, Python, TS). Adds: feeding LSP results
into the semantic index, a unified **refactoring** command surface (Rename, Extract Method, Change
Signature, Move, Inline, Safe Delete) routed to LSP code actions, plus a preview diff. Safe Delete
uses the index to check usages first.

### 4.6 Debug engine (`debug-engine`)

Code-OSS already has the DAP client, breakpoints (conditional, hit-count, logpoints, function,
exception, inline), variables, watches, call stack, debug console, `launch.json`, attach and
multi-session. **Don't rebuild any of that.** Vedik adds:
1. `editor.debug.*`, a typed facade over `IDebugService` (`start`, `continue`, `stepOver/Into/Out`,
   `breakpoints.add`, `sessions.active`, `variables.get`, `callStack.get`).
2. `defineConfig({ debug: { configurations } })`, merged with `launch.json`.
3. **Smart Step Into:** tree-sitter call sites on the current line + the DAP `stepInTargets` request,
   with a picker.
4. Better inline values; stack frame → indexed symbol (usages, implementations, related tests).
5. Adapters installed on demand from Open VSX: js-debug (bundled), Dart/Flutter, debugpy, Delve,
   CodeLLDB, Java Debug.
6. `DebugAgentAPI` for AI. **Any `evaluateExpression` call from an agent requires explicit approval
   each time**, because evaluating an expression runs code.

### 4.7 Plugins (`plugin-runtime`)

- **Native plugins:** `package.json`-style manifest with `permissions` (`workspace.read/write`,
  `terminal.execute`, `network.request`, `ui.register`, `commands.register`, `configuration.read`),
  `activate(ctx)` and `deactivate()`, and disposable subscriptions. Local plugins are trusted
  after you consent. Marketplace plugins get stronger isolation later.
- **VS Code extensions:** through the untouched Code-OSS extension host. Compatibility tiers, tracked
  by an automated suite: T1 themes/snippets/grammars → T2 language and formatters → T3
  commands/views/webviews → T4 debug/terminal/tasks → T5 remote and native-dependent.

### 4.8 AI: the user's agent, with Vedik's tools (`agent-tools`)

`EditorAgentAPI` (workspace context, read/edit file, execute command, diagnostics) +
`IndexAgentAPI` (symbols, usages, hierarchy, dependency impact) + `DebugAgentAPI`. Guardrails:
workspace-scoped permissions, a diff preview before edits apply, approval for dangerous operations,
cancellation, and an audit log of every tool call. Flagship query: *"What breaks if I change this
interface? Include implementations, usages, dependent modules and tests, then propose a refactor."*

**Provider: the user's agent (changed 2026-12-26, ADR 0010).** M6 first built a Claude chat into
Vedik over the Anthropic SDK (ADR 0008). It was replaced: Claude Code and Codex, from Open VSX, are
the AI, and Vedik gives them its index, editor-context and debugger tools over MCP, through a stdio
bridge run by Vedik's own executable that forwards to the window with the project open. Vedik adds
the bridge to the agents' settings with consent. Debugger evaluation still asks in Vedik; edits and
commands follow the agents' own permissions.

### 4.9 Flutter integration (first-class, on par with VS Code)

VS Code's Flutter experience comes from the **Dart-Code** extension (`Dart-Code.dart-code` +
`Dart-Code.flutter`, MIT, published on Open VSX). It drives the Dart analysis server (LSP), the
Flutter daemon (devices, emulators) and the Dart Debug Adapter (DAP).

- **Ship Dart-Code as a recommended built-in.** Vedik's first-run Flutter preset installs it.
  Everything VS Code users get works from day one: device picker, hot reload/restart, DevTools,
  widget inspector, Flutter Outline, pub commands, test runner, debugging, and `launch.json`.
- **Vedik adds on top** (no fork of Dart-Code):
  - Its commands and debug sessions exposed as Vedik commands, so they can be bound to the leader
    key and called from config and plugins (`SPC f r` hot reload, `SPC f d` select device).
  - Dart/Flutter tree-sitter text objects: widget (`ax/ix`, `]x/[x`; `aw/iw` stay Vim's word),
    build method, named argument. "Wrap/unwrap widget" acts on the same widget. ✓ widget, wrap.
  - Indexer adapter: pubspec packages, `part`/`part of`, exports, generated `*.g.dart` and
    `*.freezed.dart` linked to their sources, **Riverpod providers** (definition → `ref.watch/read`
    usages ✓). Not `go_router` or FastAPI routes: dropped from M3 (2026-12-24), the language
    extensions cover their navigation.
  - A Flutter workspace preset in `vedik.config.ts`: layout, keymaps, run configs, `flutter test` tasks.
- **Acceptance test (M2):** create, run, hot-reload, debug and test a Flutter app in Vedik with no
  steps that differ from VS Code. ✓ Passed 2026-12-23 (Flutter 3.50.4, Dart-Code 3.150 from Open VSX,
  Windows desktop): New Project → run → hot reload → breakpoint, stack, variables, evaluate → stop →
  Test Explorer run all. Rerun with `pnpm test:flutter-acceptance`.

## 5. Testing strategy

| Area | Approach |
|---|---|
| Commands, keymaps, hooks | Unit tests: sequences, precedence, cancellation, timeouts |
| Modal engine | **Behavioral** buffer tests (`hello world` + `ciw goodbye` → `goodbye world`), table-driven, ideally checked against real Vim |
| Syntax | Query snapshot tests per grammar; text-object fixtures per language |
| Indexer | Fixture repos (TS, Flutter, FastAPI): symbol/ref golden files; incremental-update tests; crash and resume tests |
| Config runtime | Load, hot-reload, syntax-error recovery |
| E2E | Playwright driving Electron |
| Performance | Startup time, keystroke latency (Vim on and off), indexing throughput, memory on a large repo |
| Compatibility | Top Open VSX extensions per tier, run against each upstream merge |

## 6. Roadmap (parallel tracks)

Estimates assume one experienced full-time engineer reusing Code-OSS. Treat them as rough.

| Milestone | Track A: Platform & editing | Track B: Intelligence | Exit criterion |
|---|---|---|---|
| **M0 Foundation** (wk 1–2) | Code-OSS at a pinned tag, branding, Open VSX, pnpm workspace, Windows build, CI, ADRs | Spikes: tree-sitter (built-in vs. web-tree-sitter), SQLite option | `Vedik.exe` runs, installs the Dart extension from Open VSX, and loads `vedik-core` |
| **M1 Programmable core** (wk 3–5) | Command registry, event bus, hooks, keymap engine (leader + which-key), `vedik.config.ts` runtime + hot reload + recovery mode | Syntax engine: document sync, query packs (TS/Dart/Py), expand/shrink selection | A config file adds a command + leader binding live; syntax selection works in Dart |
| **M2 Daily driver = MVP** (wk 6–9) | Hybrid Vim: modes, motions, operators, text objects, registers, counts, repeat, macros; structural `af/ic/]f` | File index + **Go to File**; symbol index + **Search Everywhere** | **You use Vedik daily** for Flutter + FastAPI work |
| **M3 Project intelligence** (wk 10–14) | Onboarding (mode picker, keymap discovery), settings UI, packaging, installer | `symbol_refs` + LSP semantic pass + dirty overlay → **Find Usages** (✓ 2026-12-24: word index + on-demand Tree-sitter pass + LSP confirmation + unsaved-editor overlay); call and type hierarchy (✓ 2026-12-24: language server first, else the index by name: callers from the word index, callees from the body, supertypes table) | Private alpha |
| **M4 Debug & refactor** (wk 15–18) | `editor.debug` API, TS debug config, Smart Step Into, frame → symbol | Refactoring surface + Safe Delete; dependency graph viewer, cycle and unused detection | Debug a Flutter app and a FastAPI service fully from config (✓ 2026-12-25: Flutter 3.50.4 Windows desktop with Dart-Code 3.150, FastAPI under debugpy 2026.6, both from Open VSX; breakpoints, stack, variables, evaluate, Smart Step Into, step out, hooks, all from `config.ts`. Rerun with `pnpm test:debug-acceptance`) |
| **M5 Plugins** (wk 19–22) | Native plugin API, manifests, permissions, docs | Index query API exposed to plugins | A third-party plugin adds a command + index query (✓ 2026-12-25: an npm-style plugin listed in config.ts adds commands that query the index (graph, cycles, symbols, usages, dependencies); its permissions hold in the editor and in Node's permission model; ADR 0007. Rerun with `pnpm test:plugin-acceptance`) |
| **M6 AI** (wk 23–27) | Agent tools, approvals, diff preview, audit log | Context engine over the index + syntax; impact analysis | The "what breaks if…" query gives an answer grounded in the index (✓ 2026-12-25: Claude: What Breaks If I Change This? runs the agent with analyze_impact (type hierarchy, usages with their enclosing declarations, importers to three levels, related tests), with edits approved through a diff and an audit log; ADR 0008. Checked against a scripted Messages API, nothing billed. Replaced 2026-12-26 (ADR 0010): the chat is gone; Claude Code and Codex get analyze_impact and the other index tools over MCP, and <leader> a w hands them the question: `pnpm test:agents-acceptance`) | 
| **M7 Ecosystem** (ongoing) | Compatibility suite T1–T5 (✓ 2026-12-26: `pnpm test:compat` installs 14 popular Open VSX extensions across the five tiers and checks each does its job, on the dev build or a packaged one with `VEDIK_APP`; 14/14 pass. It found Todo Tree failing to start because Code-OSS 1.151 moved ripgrep: packaging now puts it back at the classic path), auto-update (✓ 2026-12-26: Code-OSS's Windows updater, fed from GitHub releases through static files on the website, `scripts/update-feed.mjs`; fork patch 0008 keeps its download folder apart from VS Code's; ADR 0009, `docs/RELEASING.md`, `pnpm test:update-acceptance`), code signing, workspace config presets (✓ 2026-12-26: Python with FastAPI, and Node.js with React, Next.js and Vite, beside Flutter; `<leader> m` follows the active file's project in mixed workspaces; run configurations merge into one launch.json; `pnpm test:preset-acceptance` runs all three side by side, serving and debugging FastAPI and the web dev server) | More language adapters (Go, Rust, Java) | Public beta |

## 7. Upstream maintenance rules

- Pin a release tag and merge upstream **monthly**. CI builds against upstream `main` weekly to
  catch breakage early. (✓ 2026-12-26: `scripts/upstream-check.mjs` checks the patches against any upstream ref; the
  `Upstream` workflow runs it and compiles Code-OSS `main` with the patches every Monday; the merge steps are in
  `docs/UPSTREAM.md`. 1.151.1 is still the newest release.)
- Product changes go in separate, labeled commits; `docs/fork-patches.md` lists every core patch.
- Don't modify Monaco unless you have no other option. Prefer contributions and extensions.

## 8. Architecture Decision Records to write in M0 (`docs/adr/`)

1. Code-OSS fork and upstream strategy
2. Command system as the single source of truth
3. Config runtime: process isolation, trust model, recovery mode
4. Modal engine input precedence
5. Tree-sitter integration (reuse built-in vs. web-tree-sitter)
6. Index storage, schema, and syntax vs. semantic fact precedence
7. Plugin permissions and VS Code compatibility boundaries
8. Extension gallery (Open VSX) and licensing
9. AI agent tool permissions and audit

## 9. M0 sprint: first 10 working days (Windows)

| Day | Task |
|---|---|
| 1 | Install Node 24.22.3 (fnm, from `code-oss/.nvmrc`), Python 3.12 (**uv**), VS 2022 Build Tools ("Desktop development with C++" + Spectre libs), Git; `git init` vedik |
| 1–2 | Add `microsoft/vscode` at the latest stable tag; `npm ci`, `npm run watch`, `scripts\code.bat`; confirm the stock build |
| 2 | Branding in `product.json`: names, `applicationName: vedik`, `dataFolderName: .vedik`, win32 IDs, Open VSX gallery |
| 3 | Upstream merge script + CI (GitHub Actions on Windows) |
| 3–4 | Write ADRs 1–5 |
| 4–5 | Spikes: inventory Code-OSS tree-sitter; SQLite in a utility process (native vs. `node:sqlite`) |
| 5–6 | pnpm workspace; `editor-api` + command registry prototype with tests |
| 7 | Typed event bus + hook runner with tests |
| 8 | Keymap abstraction (sequences, leader, contexts) with tests |
| 9 | `extensions/vedik-core` wires the registry into the workbench; `vedik.hello` via the leader key |
| 10 | Config API prototype (`defineConfig` loaded via esbuild); docs update |

## 10. Decided (2026-12-22)

| Question | Decision |
|---|---|
| Open source? | **Yes, from day one.** The Vedik layer is MIT, matching Code-OSS. Public GitHub repo, open ADRs and roadmap |
| Flutter | **First-class, on par with VS Code.** See §4.9 |
| AI provider | **The user's agent: Claude Code or Codex** from Open VSX, with Vedik's tools over MCP (ADR 0010; at first a built-in Claude chat, ADR 0008). See §4.8 |
| Python tooling | **uv** for interpreters, venvs and any Python scripts in the repo |
