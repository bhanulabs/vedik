---
title: Refactoring & Safe Delete
description: One Refactor menu over the language servers' refactorings, and a Safe Delete that checks usages first.
sidebar:
  order: 4
  badge:
    text: M4
    variant: note
---

<span class="status available">Refactor menu, Safe Delete: available</span>

## Refactor This…

**Vedik: Refactor This…** (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>, leader
<kbd>r</kbd> <kbd>r</kbd>, or the editor's context menu) lists every refactoring available at the
cursor or selection, grouped: **Rename**, **Safe Delete**, then what the language server offers,
under **Extract** (function, method, variable, constant), **Inline**, **Move** (to a new file…),
**Rewrite** and others. What's there depends on the language's extension: TypeScript and
JavaScript are built in; Dart, Python and others come with their extensions.

Refactorings a server lists as unavailable show why ("Selection is not an expression") instead of
being hidden.

## Safe Delete

**Safe Delete** (<kbd>Alt</kbd>+<kbd>Delete</kbd>, leader <kbd>r</kbd> <kbd>d</kbd>) deletes the
declaration at the cursor (a function, class, method, field, variable…), but first looks for
usages, the way [Find Usages](/docs/intelligence/find-usages-and-hierarchies/) does: the language
server's references, merged with the project index.

- **No usages:** it's deleted, with its doc comment, annotations and decorators, and the blank lines
  that would otherwise leave a double gap. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes it.
- **Usages:** nothing is deleted. A list shows them, with **Show usages** and **Delete anyway…**,
  which opens the change in the Refactor Preview first.
- Uses inside the declaration (recursion) don't count. On a *use* of a name, Safe Delete works on
  the declaration it refers to.
- Without a language server for the file, occurrences of the name count as usages, and the list
  says they're unconfirmed.

To find code to delete in the first place, use [Find Unused Code](/docs/intelligence/dependency-graph/#unused-code).

**Safe Delete File** (Explorer context menu, leader <kbd>r</kbd> <kbd>D</kbd>) deletes a file to
the trash only if no file imports it, according to the [project index](/docs/intelligence/project-index/).

## From your config

[`editor.refactor`](/docs/config/editor-api/#editorrefactor) runs the same from code:

```ts
'user.cleanup': {
	title: 'Delete this if unused',
	run: async (editor) => {
		const { deleted, usages } = await editor.refactor.safeDelete();
		if (!deleted) await editor.ui.message(`Still used in ${usages.length} places`);
	},
},
```
