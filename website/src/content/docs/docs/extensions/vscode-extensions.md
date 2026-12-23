---
title: VS Code extensions
description: Install extensions from Open VSX.
sidebar:
  order: 1
---

<span class="status available">Available</span>

Vanta runs VS Code extensions in Code-OSS's standard extension host. Extensions come from
**[Open VSX](https://open-vsx.org)**, the open, vendor-neutral registry run by the Eclipse
Foundation.

## Why not the Microsoft Marketplace?

Microsoft's Visual Studio Marketplace terms only allow it to be used from Microsoft's own products.
Like other Code-OSS-based editors, Vanta uses Open VSX. Most popular extensions are published
there too.

Some Microsoft extensions are licensed only for Microsoft products, so they aren't available.
Open alternatives:

| Not available | Use instead |
|---|---|
| Pylance | basedpyright |
| C/C++ (ms-vscode.cpptools) | clangd (`llvm-vs-code-extensions.vscode-clangd`) |
| Remote - SSH / Dev Containers | Planned Vanta remote support; open-source alternatives on Open VSX |
| Live Share | n/a |

## Compatibility

Compatibility is tracked in tiers, with an automated test suite planned:

| Tier | Extension kind | Status |
|---|---|---|
| 1 | Themes, icons, snippets, grammars | <span class="status available">Works</span> |
| 2 | Language servers, formatters, linters | <span class="status available">Works</span> |
| 3 | Commands, views, webviews | <span class="status available">Works</span> |
| 4 | Debuggers, terminals, tasks | <span class="status available">Works</span> |
| 5 | Remote development, native-dependency extensions | <span class="status progress">Varies</span> |

Vanta doesn't promise that *every* extension works: some depend on proprietary APIs or on Microsoft
services. If one doesn't, please open an issue.

## Installing a .vsix

**Extensions: Install from VSIX…** in the command palette installs a downloaded `.vsix` file
directly.
