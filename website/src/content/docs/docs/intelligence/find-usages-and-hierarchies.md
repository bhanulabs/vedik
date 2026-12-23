---
title: Find Usages & hierarchies
description: Every usage, every implementation, every caller, across the project.
sidebar:
  order: 3
  badge:
    text: M3
    variant: note
---

<span class="status planned">Planned · M3</span>

## Find Usages

Invoke **Find Usages** on `fetchUser()` and get every place it's used, grouped and explained:

| Column | Example |
|---|---|
| Location | `lib/features/users/presentation/user_screen.dart:42` |
| Kind | call, reference, override, import, test |
| Container | `UserScreen.build` |
| Preview | the line, with the usage highlighted |
| Confidence | **resolved** (from the language server) or **approximate** (structural) |

## Call hierarchy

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

Results from Tree-sitter alone are labeled approximate. Results confirmed by the language server
are labeled resolved.

## Safe refactoring

The index also powers safer refactors through language servers: **Safe Delete** checks usages
before removing a symbol, and Rename, Change Signature, Move and Inline show a preview diff first.
