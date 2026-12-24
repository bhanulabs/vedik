# Find anything, from a persistent index

Vedik indexes your project in the background (Dart, TypeScript, JavaScript, Python) and keeps
the index on disk, so it's ready the moment you reopen the project.

| Keys | What it does |
|---|---|
| `Ctrl+Alt+P` | **Search Everywhere**: files, classes, functions, commands in one list. Type `UsRe` for `UserRepository` |
| `Ctrl+Alt+H` | **Call Hierarchy**: who calls this function, and what it calls. **Vedik: Type Hierarchy** does the same for supertypes and subtypes |
| `Alt+F7` | **Find Usages** of the name at the cursor, grouped as calls, reads, writes, types, imports. The language server confirms which are real references |
| `Shift+Alt+→` | Expand selection by syntax: expression, statement, function, class |

In Flutter code, the index also knows Riverpod providers: a lens above each provider counts its
`ref.watch` / `ref.read` uses.
