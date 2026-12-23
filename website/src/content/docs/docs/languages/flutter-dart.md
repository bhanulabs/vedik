---
title: Flutter & Dart
description: First-class Flutter development, on par with VS Code, plus Vanta's extras.
sidebar:
  order: 1
---

Flutter is a first-class language in Vanta. The goal: **everything you do in VS Code works the
same way in Vanta**, and Vanta adds keyboard-driven and structural features on top.

## Setup

<span class="status available">Available</span>

1. Install the [Flutter SDK](https://docs.flutter.dev/get-started/install).
2. In Vanta's Extensions view, install **Flutter** (`Dart-Code.flutter`). It installs **Dart**
   (`Dart-Code.dart-code`) too. Both come from Open VSX, published by the Dart-Code project.
3. Open your Flutter project.

From there it's the experience you know from VS Code, provided by the Dart-Code extensions: the
analysis server (completions, diagnostics, quick fixes, refactors), the device picker, hot reload
and hot restart, debugging, DevTools, the widget inspector, Flutter Outline, `pub` commands and
the test runner.

## Vanta extras

| Feature | Status |
|---|---|
| Structural selection in Dart, including whole methods | <span class="status available">Available</span> |
| Bind Flutter commands to leader keys from config | <span class="status available">Available</span> |
| Flutter workspace preset (layout, keymaps, run configs) | <span class="status planned">Planned · M2</span> |
| Vim structural text objects (`daf`, `cia`, `]f`) on Dart code | <span class="status available">Available</span> |
| Widget text object and wrap/unwrap widget | <span class="status planned">Planned · M2</span> |
| Indexing of classes, mixins, extensions, providers; `package:` imports resolved via `pubspec.yaml`; `part`/`part of`, exports | <span class="status available">Available</span> |
| Indexing of pub dependencies outside the workspace | <span class="status planned">Planned · M3</span> |
| Generated files (`*.g.dart`, `*.freezed.dart`) linked to their sources | <span class="status planned">Planned · M3</span> |
| Riverpod providers indexed: definition → every `ref.watch`/`ref.read` | <span class="status planned">Planned · M3</span> |
| `go_router` routes as navigable symbols | <span class="status planned">Planned · M3</span> |
| Debugging from `vanta.config.ts` configurations | <span class="status planned">Planned · M4</span> |

## A Flutter config

```ts
import { defineConfig } from 'vanta';

export default defineConfig({
	commands: {
		'user.flutter.test': {
			title: 'Flutter: test',
			run: (editor) => editor.terminal.run('flutter test', { name: 'Flutter' }),
		},
		'user.flutter.buildRunner': {
			title: 'Flutter: build_runner',
			run: (editor) =>
				editor.terminal.run('dart run build_runner build --delete-conflicting-outputs', { name: 'build_runner' }),
		},
	},
	keymaps: {
		leader: {
			'm r': 'flutter.hotReload',
			'm R': 'flutter.hotRestart',
			'm d': 'flutter.selectDevice',
			'm t': 'user.flutter.test',
			'm b': 'user.flutter.buildRunner',
		},
	},
});
```

The `flutter.*` ids are commands provided by the Flutter extension, so any command it offers can be
bound the same way.
