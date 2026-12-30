---
title: Commands
description: Commands provided by Vedik.
sidebar:
  order: 2
---

All of these are in the command palette under **Vedik:** and can be bound to keys or called from
config with `editor.commands.execute(id)`.

| Id | Title | Description |
|---|---|---|
| `vedik.leader` | Leader Key (Which-Key) | Open the [leader popup](/docs/editing/leader-key/) |
| `vedik.listCommands` | List Vedik Commands | Pick and run any Vedik or config command |
| `vedik.syntax.expandSelection` | Expand Selection (Syntax) | [Structural selection](/docs/editing/structural-selection/): grow |
| `vedik.syntax.shrinkSelection` | Shrink Selection (Syntax) | Structural selection: shrink |
| `vedik.syntax.nextFunction` / `previousFunction` | Go to Next / Previous Function | [Jump by structure](/docs/editing/text-objects/#jumping-in-traditional-mode); also `…Class`, `…Parameter`, `…Block`, `…Variable`, `…Conditional`, `…Loop`, `…Call`, `…Comment`, `…Widget` |
| `vedik.syntax.jump` | Go to Next Text Object | Any kind, including [your own](/docs/editing/text-objects/#advanced-defining-kinds-with-queries). Argument `{ "kind": "return", "direction": "next" \| "previous", "select": false }` |
| `vedik.syntax.select` | Select Text Object | Selects the kind around each cursor. Argument `{ "kind": "function", "inner": false }` |
| `vedik.syntax.selectToNextFunction` / `selectToPreviousFunction` | Select to Next / Previous Function | Extend the selection to the next / previous function |
| `vedik.syntax.inspect` | Inspect Syntax Node at Cursor | Show the Tree-sitter node type and range at the cursor |
| `vedik.settings.open` | Settings | Open the [settings page](/docs/config/settings/): editing mode, leader, theme, fonts, navigation keys, languages |
| `vedik.config.open` | Open Config | Open `~/.vedik/config.ts`, creating it with typings if needed |
| `vedik.config.installPackages` | Install Packages for Config… | Install npm packages into `~/.vedik` for your config to import ([npm packages](/docs/config/overview/#npm-packages)) |
| `vedik.config.reload` | Reload Config | Reload the config now |
| `vedik.config.showLog` | Show Config Log | Show the **Vedik Config** output (config logs and errors) |
| `vedik.plugins.list` | Plugins | Every [native plugin](/docs/extensions/native-plugins/), its state and permissions; allow, revoke, disable, reload (leader <kbd>v</kbd> <kbd>p</kbd>) |
| `vedik.plugins.new` | New Plugin… | Create a plugin in `~/.vedik/plugins/` with an example command |
| `vedik.plugins.reload` | Reload Plugins | Find plugins again and reload them all |
| `vedik.plugins.showLog` | Show Plugins Log | Show the **Vedik Plugins** output (plugin logs and errors) |
| `vedik.ai.open` | AI: Open Agent | Open your [AI agent](/docs/ai/agents/), Claude Code or Codex; offers to install one (leader <kbd>a</kbd> <kbd>a</kbd>) |
| `vedik.ai.whatBreaks` | AI: What Breaks If I Change This? | Ask the agent about the declaration at the cursor: implementations, usages, dependent modules, tests and a refactor (leader <kbd>a</kbd> <kbd>w</kbd>, editor context menu) |
| `vedik.ai.askSelection` | AI: Add Selection to Agent | Add the selection to the agent's conversation (leader <kbd>a</kbd> <kbd>s</kbd>) |
| `vedik.ai.newChat` | AI: New Conversation | A new conversation in the agent (leader <kbd>a</kbd> <kbd>n</kbd>) |
| `vedik.ai.chooseAgent` | AI: Choose Agent… | Pick Claude Code or Codex, saved to `vedik.ai.agent` (leader <kbd>a</kbd> <kbd>c</kbd>) |
| `vedik.ai.connect` / `disconnect` | AI: Connect Agents to the Project Index / Disconnect… | Add or remove the `vedik` MCP server in Claude Code's and Codex's settings |
| `vedik.ai.showLog` | AI: Show Agent Tool Calls | Every call an agent made to Vedik's tools (leader <kbd>a</kbd> <kbd>l</kbd>) |
| `vedik.search.everywhere` | Search Everywhere | [Files, symbols and commands](/docs/intelligence/search-everywhere/) in one list. Args: `{ scope?, query? }` |
| `vedik.search.files` | Go to File (Project Index) | Search Everywhere scoped to files |
| `vedik.search.symbols` | Go to Symbol in Project | Search Everywhere scoped to symbols |
| `vedik.findUsages` | Find Usages | [Usages of the name at the cursor](/docs/intelligence/find-usages-and-hierarchies/) in the References view |
| `vedik.callHierarchy` | Call Hierarchy | [Callers and callees](/docs/intelligence/find-usages-and-hierarchies/#call-hierarchy) of the function at the cursor: the language server's, else the index's. Argument `{ "index": true }` skips the language server |
| `vedik.typeHierarchy` | Type Hierarchy | [Supertypes and subtypes](/docs/intelligence/find-usages-and-hierarchies/#type-hierarchy) of the type at the cursor, the same way |
| `vedik.index.status` | Project Index Status | Counts, rescan, restart, log for the [project index](/docs/intelligence/project-index/) |
| `vedik.index.rescan` | Rescan Project Index | Reconcile the index with the disk now |
| `vedik.graph.dependencies` | Show Dependency Graph | The current file's imports and importers as a graph (leader <kbd>s</kbd> <kbd>d</kbd>, Explorer menu) |
| `vedik.graph.folders` | Show Folder Dependency Graph | The project as folders, with import cycles (leader <kbd>s</kbd> <kbd>D</kbd>) |
| `vedik.unused.find` | Find Unused Code | Files nothing imports and declarations nothing uses, in the Unused Code view (leader <kbd>r</kbd> <kbd>u</kbd>) |
| `vedik.refactor` | Refactor This… | Every refactoring at the cursor or selection: Rename, Safe Delete, Extract, Inline, Move… (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>, leader <kbd>r</kbd> <kbd>r</kbd>) |
| `vedik.refactor.safeDelete` | Safe Delete | Delete the declaration at the cursor if nothing uses it (<kbd>Alt</kbd>+<kbd>Delete</kbd>, leader <kbd>r</kbd> <kbd>d</kbd>) |
| `vedik.refactor.safeDeleteFile` | Safe Delete File | Delete a file (to the trash) if no file imports it (Explorer menu, leader <kbd>r</kbd> <kbd>D</kbd>) |
| `vedik.debug.start` | Start Debugging… | Pick a debug configuration from config.ts or launch.json and start it (leader <kbd>d</kbd> <kbd>d</kbd>) |
| `vedik.debug.frameActions` | Go from Frame… | While paused: the focused frame's function, then its declaration, usages, callers, implementations, related tests or file dependencies (Call Stack menu, leader <kbd>d</kbd> <kbd>f</kbd>) |
| `vedik.debug.smartStepInto` | Smart Step Into | While paused: pick one of the calls on the line and step into it (<kbd>Shift</kbd>+<kbd>F7</kbd>, leader <kbd>d</kbd> <kbd>s</kbd>) |
| `vedik.index.toggleGenerated` | Go to Generated File or Source | In a generated file, open its source; in a source file, its generated files (`*.g.dart`, `*.freezed.dart`…) |
| `vedik.python.menu` | Python Actions | Every action of the [Python preset](/docs/languages/python/#the-python-preset) in one list |
| `vedik.python.run` / `vedik.python.runFile` | Python: Debug App (FastAPI) or Current File / Debug Current File | debugpy, with the project's interpreter |
| `vedik.python.runWithoutDebugging` | Python: Run Without Debugging | `uvicorn --reload` for a FastAPI app, else the current file in a terminal |
| `vedik.python.routes` | Python: Go to FastAPI Route… | Every route of the active project, with router prefixes |
| `vedik.python.createLaunchConfigs` | Python: Create Run Configurations | Add FastAPI, current file and pytest to `launch.json` |
| `vedik.python.addPackage` / `vedik.python.sync` | Python: Add Package… / Install Dependencies | `uv add` / `uv sync`, or pip |
| `vedik.node.menu` | Node.js Actions | Every action of the [Node.js preset](/docs/languages/typescript-javascript/#the-nodejs-preset) in one list |
| `vedik.node.dev` / `vedik.node.stop` | Node.js: Start / Stop Dev Server | The `dev`, `start` or `serve` script, with the project's package manager |
| `vedik.node.debugDev` / `vedik.node.debugBrowser` | Node.js: Debug Dev Server / Debug in Browser | Server code in a JavaScript Debug Terminal / the page in Edge or Chrome |
| `vedik.node.runScript` | Node.js: Run Script… | Pick a package.json script |
| `vedik.node.createLaunchConfigs` | Node.js: Create Run Configurations | Add dev server, browser and current file to `launch.json` |
| `vedik.flutter.menu` | Flutter Actions | Every action of the [Flutter preset](/docs/languages/flutter-dart/#the-flutter-preset) in one list |
| `vedik.flutter.run` | Flutter: Run App | Selected `launch.json` config, else `lib/main.dart` of the active project |
| `vedik.flutter.runWithoutDebugging` / `vedik.flutter.runProfile` | Flutter: Run Without Debugging / in Profile Mode | |
| `vedik.flutter.createLaunchConfigs` | Flutter: Create Run Configurations | Write `.vscode/launch.json` (debug/profile/release per project) |
| `vedik.flutter.buildRunner` / `vedik.flutter.buildRunnerWatch` | Flutter: build_runner build / watch | Runs in the active project |
| `vedik.flutter.analyze` | Flutter: Analyze | `flutter analyze` in the active project |
| `vedik.flutter.wrap`, `wrapColumn`, `wrapRow`, `wrapPadding`, `wrapCenter`, `wrapBuilder` | Flutter: Wrap with … | Analysis server assist on the widget around the cursor |
| `vedik.flutter.removeWidget`, `moveWidgetUp`, `moveWidgetDown`, `convertToStateful` | Flutter: Remove / Move / Convert widget | Analysis server assist on the widget around the cursor |
| `vedik.flutter.widgetActions` | Flutter: Widget Actions… | All Flutter assists at the cursor |
| `vedik.flutter.selectWidget` | Flutter: Select Widget | Select the widget around the cursor; again for the enclosing one |
| `vedik.flutter.providerUsages` | Flutter: Find Provider Usages | A Riverpod provider's declarations and `ref.*` uses. Argument: provider name (default: at the cursor) |
| `vedik.flutter.installExtension` | Flutter: Install Dart-Code Extension | Install `Dart-Code.flutter` from Open VSX |
| `vedik.vim.toggle` | Toggle Vim Mode | Turn [Vim mode](/docs/editing/hybrid-editing/) on or off (setting `vedik.vim.enabled`) |
| `vedik.onboarding.open` | Get Started with Vedik | Open the first-start walkthrough |
| `vedik.onboarding.setMode` | Choose Editing Mode (Traditional or Vim) | Argument: `"traditional"` or `"vim"`; without one, asks |
| `vedik.onboarding.setUpLanguages` | Install Language Support | Pick language extensions from Open VSX; the ones this workspace uses are pre-selected |
| `vedik.hello` | Hello from Vedik | Installation check |

## Output channels

| Channel | Contents |
|---|---|
| **Vedik** | Core activation, syntax engine, command failures |
| **Vedik Config** | Config loading, `editor.log()` output, config errors and stack traces |
