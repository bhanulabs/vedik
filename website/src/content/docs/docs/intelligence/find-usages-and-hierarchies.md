---
title: Find Usages & hierarchies
description: Every usage of a name across the project, confirmed by the language server; call and type hierarchy.
sidebar:
  order: 3
  badge:
    text: M3
    variant: note
---

<span class="status available">Find Usages, hierarchies: available</span> <span class="status available">Graphs: [available](/docs/intelligence/dependency-graph/)</span>

## Find Usages

Put the cursor on a name and press <kbd>Alt</kbd>+<kbd>F7</kbd> (or right-click → **Find Usages**,
<kbd>SPC</kbd> <kbd>s</kbd> <kbd>u</kbd>, or `gr` in Vim mode). The results open in the
**References** view, grouped by kind, then by file:

| Group | What it holds |
|---|---|
| Declarations | Where the name is declared: classes, methods, fields, parameters, variables |
| Writes | Assignments, `x++`, object-literal keys, Dart `this.field` initializers |
| Reads | Every other use as a value |
| Calls | Function and method calls, constructor calls (`Foo()`, `new Foo()`, `const Foo()`) |
| Type references | Annotations, `extends` / `implements`, generic arguments |
| Imports | `import`, `show`, `from … import` |
| Other references | References the language server found where the index has no Tree-sitter grammar |
| Name matches | Same name, but not a reference to this symbol (collapsed) |

Each line shows the source with the name highlighted, its line number and the enclosing
declaration (`UserScreen.build`). <kbd>F4</kbd> / <kbd>Shift</kbd>+<kbd>F4</kbd> step through the
results, and the usages are highlighted in open editors.

### How it works

Two sources run at the same time:

1. **The project index.** It keeps a word index: which identifiers occur in which file. Find
   Usages parses only those files with Tree-sitter, finds every occurrence of the name and
   classifies it. Unsaved editors are searched instead of their files on disk. Comments and
   strings never match. On a 15,000-file TypeScript tree, a name used in 700 files takes about
   1 second.
2. **The language server.** Vedik asks it for references at the cursor (Dart analysis server,
   TypeScript, Pylance… whichever extension provides them) and waits up to 5 seconds.

When the language server answers, its references are the usages, and other occurrences of the
name go under **Name matches**. Two methods called `add` on different classes are told apart.
When it doesn't answer (no language extension, still starting, or too slow), every occurrence is
shown, and the header says "by name". Languages: Dart, TypeScript, JavaScript and Python.

:::note
Right after a project opens, a language server may answer before it has loaded every file. The
uses it hasn't seen yet then appear under **Name matches** rather than missing. Run Find Usages
again (or press refresh in the References view) once it's ready.
:::

`gR` in Vim mode keeps the quick **Peek References** of VS Code.

## Call hierarchy

Put the cursor in a function or on its name and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>H</kbd>
(or right-click → **Call Hierarchy**, or <kbd>SPC</kbd> <kbd>s</kbd> <kbd>c</kbd>). The
**References** view shows who calls it and what it calls, and each node expands further:

```
Repo.load                     lib/repo.dart
├─ Called by
│  ├─ Screen.build            lib/screen.dart · 2 calls
│  │  └─ Screen.refresh       lib/screen.dart
│  └─ top                     lib/screen.dart
└─ Calls
   ├─ fetch                   lib/repo.dart
   └─ parse                   lib/repo.dart
      └─ User                 lib/repo.dart
```

Clicking a node opens the call. Hovering it lists every call site.

## Type hierarchy

Put the cursor in a class, interface, mixin or enum, or on its name, and run **Vedik: Type
Hierarchy** (<kbd>SPC</kbd> <kbd>s</kbd> <kbd>t</kbd>, or right-click → **Type Hierarchy**).
You get its supertypes and its subtypes, each with how it is related: `extends`, `implements`,
`with` (Dart mixins) or `on` (Dart mixin constraints). This is useful for an abstract repository with
several implementations. A supertype the project doesn't declare, such as Flutter's
`StatelessWidget`, is listed as "not in the project".

## Where the answers come from

A language server that offers a hierarchy answers first, in the References view's own Call or Type
Hierarchy. Its answer is exact: `load` means *this* `load`. tsserver does this for calls in TypeScript
and JavaScript, and Dart-Code for both hierarchies in Dart.

Without one, or when it has nothing at the cursor, the [project index](/docs/intelligence/project-index/)
answers by name, and the view says so ("by name, from the project index"):

| | From the index |
|---|---|
| Callers | Every call of the name ([Find Usages](#find-usages)), grouped by the function it's in. Top-level calls are grouped by file |
| Callees | The calls in the function's body, each matched to the project declaration with that name. Calls into the SDK or dependencies aren't listed |
| Supertypes | The types named in the declaration's header |
| Subtypes | The declarations that name it in their headers |

Matching stays within the language family: a Dart `Shape` never matches a TypeScript `Shape`. When
several declarations share a name, the node says how many others there are ("or 2 others named
load"), because calls to any of them are listed.

The VS Code extension API uses one hierarchy provider per file, with no fallback. That's why Vedik
runs its own commands rather than registering the index as a provider, which could hide the
language server's results.

## Graphs and analysis

| Capability | Answers |
|---|---|
| Dependency graph | Which modules depend on which. Presentation → Domain → Data |
| Circular dependencies | Where the import cycles are |
| Unused code | Classes and functions with no usages (tests counted separately) |
| Impact analysis | What could break if this API changes: implementations, callers, dependent modules, tests |
| Architecture rules | Flag violations such as "presentation must not import data" |

As with Find Usages, results confirmed by the language server are kept apart from structural
(name-based) ones.

## Safe refactoring

The index also powers safer refactors through language servers: **Safe Delete** checks usages
before removing a symbol, and Rename, Change Signature, Move and Inline show a preview diff first.
