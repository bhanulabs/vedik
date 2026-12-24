---
title: Find Usages & hierarchies
description: Every usage of a name across the project, confirmed by the language server; hierarchies next.
sidebar:
  order: 3
  badge:
    text: M3
    variant: note
---

<span class="status available">Find Usages: available</span> <span class="status planned">Hierarchies, graphs: planned</span>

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
2. **The language server.** Vanta asks it for references at the cursor (Dart analysis server,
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

## Call hierarchy <span class="status planned">Planned</span>

Who calls this function, and who calls them, as a tree you can expand:

```
fetchUser()
└─ UserController.load()
   └─ UserScreen.initState()
      └─ … 
```

## Type hierarchy

Supertypes, subtypes and implementations of a class or interface. Useful for abstract
repositories with several implementations.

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
