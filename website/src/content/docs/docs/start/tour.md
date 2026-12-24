---
title: Ten-minute tour
description: The leader key, structural selection and your first config, in ten minutes.
sidebar:
  order: 3
---

On the first start, Vedik opens **Get Started with Vedik**, a five-step walkthrough:

1. **Traditional or Vim:** one click sets your editing mode.
2. **Meet the leader key.**
3. **Make it yours:** opens `~/.vedik/config.ts` with a live example.
4. **Find anything:** Search Everywhere and Find Usages.
5. **Set up your languages:** installs Flutter, Python, ESLint or Prettier support from Open VSX,
   pre-selecting what your workspace uses (a `pubspec.yaml` selects Flutter).

Reopen it any time with **Vedik: Get Started with Vedik** from the command palette. This tour
goes into more depth.

## 1. The leader key (1 minute)

Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>. A popup lists what you can press next:

```
Vedik  SPC
  b     +buffer
  e     +syntax
  f     +file
  g     +git
  s     +search
  SPC   Search Everywhere
  :     Command palette
  t     +terminal
  v     +vedik
  w     +window
```

Type <kbd>f</kbd> then <kbd>f</kbd> to find a file, or <kbd>w</kbd> <kbd>v</kbd> to split
right. You don't need to memorize anything: the popup shows the next step each time.
[More about the leader key →](/docs/editing/leader-key/)

## 2. Select by structure (2 minutes)

Open a Dart, TypeScript, JavaScript or Python file. Put the cursor on an identifier inside a
function and press <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>→</kbd> repeatedly:

```dart
Future<User> fetchUser(String id) async {
  final user = await api.getUser(id);   // getUser → api.getUser(id) → statement
  return user;                          // → body contents → { … } → whole method
}
```

<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>←</kbd> walks back down. This is Tree-sitter at work: the
steps follow the code's structure, not words or lines.
[More about structural selection →](/docs/editing/structural-selection/)

## 3. Your first config (5 minutes)

Run **Vedik: Open Config** (or press <kbd>v</kbd> <kbd>c</kbd> in the leader popup).
Vedik creates `~/.vedik/config.ts` with type definitions, so you get completions as you type. It
starts full of commented examples to uncomment and try. A small one:

```ts
import { defineConfig, commands } from 'vedik';

export default defineConfig({
	commands: {
		'user.flutterTest': {
			title: 'Flutter: run tests',
			run: (editor) => editor.terminal.run('flutter test', { name: 'Flutter' }),
		},
		'user.todo': {
			title: 'Insert a TODO',
			run: (editor) => editor.text.insert('// TODO: '),
		},
	},
	keymaps: {
		leader: {
			'u t': 'user.flutterTest',
			'u i': 'user.todo',
			'u z': commands.workbench.action.toggleZenMode,
		},
	},
});
```

Save. The config reloads immediately. Now <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd>
<kbd>u</kbd> <kbd>t</kbd> runs your tests, and <kbd>u</kbd> <kbd>i</kbd> writes a TODO at the cursor.
Type `commands.` to browse every command in your editor, and `editor.` to see what your code can do.

Make a typo on purpose and save: the ⚙ Vedik status bar item turns red, the error appears on the
right line, and Vedik keeps running on defaults. Fix it and save again.
[More about configuration →](/docs/config/overview/)

## 4. Settings without code (1 minute)

Not everything needs a config. Run **Vedik: Settings** (leader <kbd>v</kbd> <kbd>s</kbd>) for one page
with the everyday choices: traditional or Vim, the leader key, the system clipboard, theme and
font, which keys jump to functions and classes, and your languages' setup.
[More about the settings page →](/docs/config/settings/)

## 5. Bring your extensions (2 minutes)

Open the Extensions view and install what you use: **Flutter** (Dart-Code), ESLint, Prettier,
GitLens… They come from Open VSX and run in the standard extension host.
[More about extensions →](/docs/extensions/vscode-extensions/)
