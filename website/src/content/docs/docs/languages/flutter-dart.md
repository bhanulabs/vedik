---
title: Flutter & Dart
description: First-class Flutter development, on par with VS Code, plus Vedik's extras.
sidebar:
  order: 1
---

Flutter is a first-class language in Vedik. The goal: **everything you do in VS Code works the
same way in Vedik**, and Vedik adds keyboard-driven and structural features on top.

## Setup

<span class="status available">Available</span>

1. Install the [Flutter SDK](https://docs.flutter.dev/get-started/install).
2. Open your Flutter project. Vedik notices it (a `pubspec.yaml` that depends on the Flutter SDK)
   and offers to install the **Flutter** extension (`Dart-Code.flutter`, which brings **Dart**,
   `Dart-Code.dart-code`, with it) from Open VSX. You can also run **Vedik: Flutter: Install
   Dart-Code Extension**.

From there it's the experience you know from VS Code, provided by the Dart-Code extensions: the
analysis server (completions, diagnostics, quick fixes, refactors), the device picker, hot reload
and hot restart, debugging, DevTools, the widget inspector, `pub` commands and the test runner.
<kbd>F5</kbd>, `launch.json` and the Testing view work the same way.

## The Flutter preset

<span class="status available">Available · M2</span>

When the workspace contains a Flutter project, Vedik turns on its Flutter preset. Nothing is
written to your project unless you ask.

**Leader bindings under <kbd>SPC</kbd> <kbd>m</kbd>** (shown in the which-key popup):

| Keys | Action | Keys | Action |
|---|---|---|---|
| <kbd>m</kbd> <kbd>m</kbd> | All Flutter actions (menu) | <kbd>m</kbd> <kbd>d</kbd> | Select device |
| <kbd>m</kbd> <kbd>s</kbd> | Run (debug) | <kbd>m</kbd> <kbd>e</kbd> | Launch emulator |
| <kbd>m</kbd> <kbd>S</kbd> | Stop | <kbd>m</kbd> <kbd>n</kbd> | Run without debugging |
| <kbd>m</kbd> <kbd>r</kbd> | Hot reload | <kbd>m</kbd> <kbd>P</kbd> | Run in profile mode |
| <kbd>m</kbd> <kbd>R</kbd> | Hot restart | <kbd>m</kbd> <kbd>i</kbd> | Inspect widget |
| <kbd>m</kbd> <kbd>D</kbd> | DevTools | <kbd>m</kbd> <kbd>o</kbd> | Outline (widget tree) |
| <kbd>m</kbd> <kbd>a</kbd> | `flutter analyze` | <kbd>m</kbd> <kbd>c</kbd> | `flutter clean` |
| <kbd>m</kbd> <kbd>l</kbd> | Create run configurations | <kbd>m</kbd> <kbd>h</kbd> | `flutter doctor` |
| <kbd>m</kbd> <kbd>t</kbd> … | **+test**: <kbd>t</kbd> at cursor, <kbd>f</kbd> file, <kbd>a</kbd> all, <kbd>l</kbd> rerun last, <kbd>d</kbd> debug at cursor, <kbd>g</kbd> go to test/implementation | | |
| <kbd>m</kbd> <kbd>b</kbd> … | **+build_runner**: <kbd>b</kbd> build, <kbd>w</kbd> watch | | |
| <kbd>m</kbd> <kbd>p</kbd> … | **+pub**: <kbd>g</kbd> get, <kbd>u</kbd> upgrade, <kbd>o</kbd> outdated | | |
| <kbd>m</kbd> <kbd>w</kbd> … | **+widget**: see below | | |
| <kbd>m</kbd> <kbd>u</kbd> | [Riverpod provider usages](#riverpod) | | |

**Widget refactors from the keyboard.** The Dart analysis server's Flutter assists, at the
cursor, without opening the light bulb menu:

| Keys | Action |
|---|---|
| <kbd>m</kbd> <kbd>w</kbd> <kbd>w</kbd> | Wrap with widget… |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>c</kbd> / <kbd>r</kbd> / <kbd>p</kbd> / <kbd>C</kbd> / <kbd>b</kbd> | Wrap with Column / Row / Padding / Center / Builder |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>d</kbd> | Remove widget (unwrap) |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>k</kbd> / <kbd>j</kbd> | Move widget up / down |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>s</kbd> | Convert to StatefulWidget |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>a</kbd> | All Flutter widget actions at the cursor |
| <kbd>m</kbd> <kbd>w</kbd> <kbd>v</kbd> | Select widget (again: the enclosing widget) |

Wrap, remove and move act on the widget around the cursor, the same one the Vim
[`ix` text object](/docs/editing/text-objects/#flutter-widgets) selects, so the cursor doesn't
have to be on the constructor name.

**Run.** <kbd>SPC</kbd> <kbd>m</kbd> <kbd>s</kbd> runs the selected `launch.json` configuration if
you have one (like <kbd>F5</kbd>), otherwise `lib/main.dart` of the project you're editing on the
selected device. In a workspace with several apps (`example/`, `apps/*`, a monorepo), "the
project" is always the one containing the active file.

**Run configurations.** **Vedik: Flutter: Create Run Configurations** (<kbd>SPC</kbd> <kbd>m</kbd>
<kbd>l</kbd>) adds debug, profile and release configurations for every Flutter project in the
workspace to `.vscode/launch.json`. It keeps what's there, comments and other configurations
included, and doesn't add a name twice.

**Tasks.** *Terminal → Run Task → Flutter* lists `flutter analyze`, `flutter test`,
`flutter pub get`, `flutter gen-l10n`, and `build_runner build` / `watch` for projects that use
`build_runner`. Each runs in its project's folder with the SDK Dart-Code uses (`dart.flutterSdkPath`,
else `flutter` on `PATH`). Reference them in `tasks.json` as `{ "type": "vedik-flutter", "task": "buildRunner" }`.

Turn the preset off with the setting `"vedik.flutter.preset": "off"`. Your own `<leader> m …`
bindings in config always win over the preset's.

**With other projects in the workspace.** A Flutter app next to its backend (the
[Python preset](/docs/languages/python/#the-python-preset)) or a web front end (the
[Node.js preset](/docs/languages/typescript-javascript/#the-nodejs-preset)) is fine:
<kbd>SPC</kbd> <kbd>m</kbd> belongs to the project of the file you're in.

## Riverpod

The [project index](/docs/intelligence/project-index/) understands Riverpod providers:

- **Providers are symbols.** `final cartProvider = StateProvider<int>(…)` and every other
  `…Provider` declaration, plus the providers `riverpod_generator` creates from `@riverpod`
  functions and classes: `@riverpod Future<User> currentUser(…)` is indexed as
  `currentUserProvider`, pointing at your function rather than at `*.g.dart`.
  [Search Everywhere](/docs/intelligence/search-everywhere/) finds them (`#cartProv`).
- **Uses are indexed.** Every `ref.watch`, `ref.read`, `ref.listen`, `ref.invalidate`,
  `ref.refresh` and `ref.exists` of a provider, including `ref.read(userProvider(3).notifier)`.
- **CodeLens** above each provider shows how it is used: `1 watch · 2 read`. Click it for the list.
- **Vedik: Flutter: Find Provider Usages** (<kbd>SPC</kbd> <kbd>m</kbd> <kbd>u</kbd>) lists a
  provider's declarations and uses, previewing each as you move through them. Run it on a provider
  name, or on a `@riverpod` function or class: Dart's own Find References can't get from
  `currentUser` to the uses of `currentUserProvider`, the index can.

The index is syntactic: it matches names, so two providers with the same name in different
packages share their uses.

## Vedik extras

| Feature | Status |
|---|---|
| Structural selection in Dart, including whole methods | <span class="status available">Available</span> |
| Bind Flutter commands to leader keys from config | <span class="status available">Available</span> |
| Flutter workspace preset: leader bindings, run configs, tasks, Dart-Code setup | <span class="status available">Available</span> |
| Vim structural text objects (`daf`, `cia`, `]f`) on Dart code | <span class="status available">Available</span> |
| Wrap/unwrap/move widget from the keyboard | <span class="status available">Available</span> |
| Widget text object for Vim (`dax`, `cix`, `]x`) and Select Widget | <span class="status available">Available</span> |
| Indexing of classes, mixins, extensions, providers; `package:` imports resolved via `pubspec.yaml`; `part`/`part of`, exports | <span class="status available">Available</span> |
| Indexing of pub dependencies outside the workspace (pub cache, Flutter SDK) from `.dart_tool/package_config.json` | <span class="status available">Available · M3</span> |
| Generated files (`*.g.dart`, `*.freezed.dart`) linked to their sources: **Go to Generated File or Source** (leader <kbd>f</kbd> <kbd>g</kbd>) | <span class="status available">Available · M3</span> |
| Riverpod providers indexed: definition (including `@riverpod`) → every `ref.watch`/`ref.read`/`ref.listen` | <span class="status available">Available</span> |
| [Debugging from `config.ts` configurations](/docs/config/overview/#debug-configurations) | <span class="status available">Available · M4</span> |

## Customizing the preset

Add or replace bindings in your config. Yours take precedence over the preset's:

```ts
import { defineConfig } from 'vedik';

export default defineConfig({
	commands: {
		'user.flutter.goldens': {
			title: 'Flutter: update goldens',
			run: (editor) => editor.terminal.run('flutter test --update-goldens', { name: 'Flutter' }),
		},
	},
	keymaps: {
		leader: {
			'm t u': 'user.flutter.goldens',         // new key in the +test group
			'm r': 'flutter.hotRestart',              // swap reload and restart
			'm R': 'flutter.hotReload',
			'm w e': 'vedik.flutter.wrapCenter',      // your own widget key
		},
	},
});
```

Any command works: the preset's `vedik.flutter.*` commands (see the
[command reference](/docs/reference/commands/)), and every `flutter.*`/`dart.*` command of the
Flutter extension.
