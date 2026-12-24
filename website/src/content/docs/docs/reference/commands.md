---
title: Commands
description: Commands provided by Vanta.
sidebar:
  order: 2
---

All of these are in the command palette under **Vanta:** and can be bound to keys or called from
config with `editor.commands.execute(id)`.

| Id | Title | Description |
|---|---|---|
| `vanta.leader` | Leader Key (Which-Key) | Open the [leader popup](/docs/editing/leader-key/) |
| `vanta.listCommands` | List Vanta Commands | Pick and run any Vanta or config command |
| `vanta.syntax.expandSelection` | Expand Selection (Syntax) | [Structural selection](/docs/editing/structural-selection/): grow |
| `vanta.syntax.shrinkSelection` | Shrink Selection (Syntax) | Structural selection: shrink |
| `vanta.syntax.nextFunction` / `previousFunction` | Go to Next / Previous Function | [Jump by structure](/docs/editing/text-objects/#jumping-in-traditional-mode); also `…Class`, `…Parameter`, `…Block`, `…Variable`, `…Conditional`, `…Loop`, `…Call`, `…Comment`, `…Widget` |
| `vanta.syntax.jump` | Go to Next Text Object | Any kind, including [your own](/docs/editing/text-objects/#advanced-defining-kinds-with-queries). Argument `{ "kind": "return", "direction": "next" \| "previous", "select": false }` |
| `vanta.syntax.select` | Select Text Object | Selects the kind around each cursor. Argument `{ "kind": "function", "inner": false }` |
| `vanta.syntax.selectToNextFunction` / `selectToPreviousFunction` | Select to Next / Previous Function | Extend the selection to the next / previous function |
| `vanta.syntax.inspect` | Inspect Syntax Node at Cursor | Show the Tree-sitter node type and range at the cursor |
| `vanta.config.open` | Open Config | Open `~/.vanta/config.ts`, creating it with typings if needed |
| `vanta.config.reload` | Reload Config | Reload the config now |
| `vanta.config.showLog` | Show Config Log | Show the **Vanta Config** output (config logs and errors) |
| `vanta.search.everywhere` | Search Everywhere | [Files, symbols and commands](/docs/intelligence/search-everywhere/) in one list. Args: `{ scope?, query? }` |
| `vanta.search.files` | Go to File (Project Index) | Search Everywhere scoped to files |
| `vanta.search.symbols` | Go to Symbol in Project | Search Everywhere scoped to symbols |
| `vanta.findUsages` | Find Usages | [Usages of the name at the cursor](/docs/intelligence/find-usages-and-hierarchies/) in the References view |
| `vanta.callHierarchy` | Call Hierarchy | [Callers and callees](/docs/intelligence/find-usages-and-hierarchies/#call-hierarchy) of the function at the cursor: the language server's, else the index's. Argument `{ "index": true }` skips the language server |
| `vanta.typeHierarchy` | Type Hierarchy | [Supertypes and subtypes](/docs/intelligence/find-usages-and-hierarchies/#type-hierarchy) of the type at the cursor, the same way |
| `vanta.index.status` | Project Index Status | Counts, rescan, restart, log for the [project index](/docs/intelligence/project-index/) |
| `vanta.index.rescan` | Rescan Project Index | Reconcile the index with the disk now |
| `vanta.flutter.menu` | Flutter Actions | Every action of the [Flutter preset](/docs/languages/flutter-dart/#the-flutter-preset) in one list |
| `vanta.flutter.run` | Flutter: Run App | Selected `launch.json` config, else `lib/main.dart` of the active project |
| `vanta.flutter.runWithoutDebugging` / `vanta.flutter.runProfile` | Flutter: Run Without Debugging / in Profile Mode | |
| `vanta.flutter.createLaunchConfigs` | Flutter: Create Run Configurations | Write `.vscode/launch.json` (debug/profile/release per project) |
| `vanta.flutter.buildRunner` / `vanta.flutter.buildRunnerWatch` | Flutter: build_runner build / watch | Runs in the active project |
| `vanta.flutter.analyze` | Flutter: Analyze | `flutter analyze` in the active project |
| `vanta.flutter.wrap`, `wrapColumn`, `wrapRow`, `wrapPadding`, `wrapCenter`, `wrapBuilder` | Flutter: Wrap with … | Analysis server assist on the widget around the cursor |
| `vanta.flutter.removeWidget`, `moveWidgetUp`, `moveWidgetDown`, `convertToStateful` | Flutter: Remove / Move / Convert widget | Analysis server assist on the widget around the cursor |
| `vanta.flutter.widgetActions` | Flutter: Widget Actions… | All Flutter assists at the cursor |
| `vanta.flutter.selectWidget` | Flutter: Select Widget | Select the widget around the cursor; again for the enclosing one |
| `vanta.flutter.providerUsages` | Flutter: Find Provider Usages | A Riverpod provider's declarations and `ref.*` uses. Argument: provider name (default: at the cursor) |
| `vanta.flutter.installExtension` | Flutter: Install Dart-Code Extension | Install `Dart-Code.flutter` from Open VSX |
| `vanta.vim.toggle` | Toggle Vim Mode | Turn [Vim mode](/docs/editing/hybrid-editing/) on or off (setting `vanta.vim.enabled`) |
| `vanta.onboarding.open` | Get Started with Vanta | Open the first-start walkthrough |
| `vanta.onboarding.setMode` | Choose Editing Mode (Traditional or Vim) | Argument: `"traditional"` or `"vim"`; without one, asks |
| `vanta.onboarding.setUpLanguages` | Install Language Support | Pick language extensions from Open VSX; the ones this workspace uses are pre-selected |
| `vanta.hello` | Hello from Vanta | Installation check |

## Output channels

| Channel | Contents |
|---|---|
| **Vanta** | Core activation, syntax engine, command failures |
| **Vanta Config** | Config loading, `editor.log()` output, config errors and stack traces |
