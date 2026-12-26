---
title: VS Code extensions
description: Install extensions from Open VSX.
sidebar:
  order: 1
---

<span class="status available">Available</span>

Vedik runs VS Code extensions in Code-OSS's standard extension host. Extensions come from
**[Open VSX](https://open-vsx.org)**, the open, vendor-neutral registry run by the Eclipse
Foundation.

## Why not the Microsoft Marketplace?

Microsoft's Visual Studio Marketplace terms only allow it to be used from Microsoft's own products.
Like other Code-OSS-based editors, Vedik uses Open VSX. Most popular extensions are published
there too.

Some Microsoft extensions are licensed only for Microsoft products, so they aren't available.
Open alternatives:

| Not available | Use instead |
|---|---|
| Pylance | basedpyright |
| C/C++ (ms-vscode.cpptools) | clangd (`llvm-vs-code-extensions.vscode-clangd`) |
| Remote - SSH / Dev Containers | Planned Vedik remote support; open-source alternatives on Open VSX |
| Live Share | n/a |

## Compatibility

Compatibility is tracked in tiers:

| Tier | Extension kind | Status |
|---|---|---|
| 1 | Themes, icons, snippets, grammars | <span class="status available">Works</span> |
| 2 | Language servers, formatters, linters | <span class="status available">Works</span> |
| 3 | Commands, views, webviews | <span class="status available">Works</span> |
| 4 | Debuggers, terminals, tasks | <span class="status available">Works</span> |
| 5 | Remote development, native-dependency extensions | <span class="status progress">Varies</span> |

Vedik doesn't promise that *every* extension works: some depend on proprietary APIs or on Microsoft
services. If one doesn't, please open an issue.

### Tested extensions

An automated suite installs popular extensions from Open VSX and checks that each one does its job in Vedik, not just that it installs. Run it yourself with `pnpm test:compat` (add `--update-docs` to refresh this table).

<!-- compat:start -->
Last run 2026-12-26 against Vedik packaged build (Code-OSS 1.151.1).

| Tier | Extension | Version | What is checked | Result |
|---|---|---|---|---|
| T1 | [Dracula](https://open-vsx.org/extension/dracula-theme/theme-dracula) | 2.25.1 | The theme applies | <span class="status available">Works</span> |
| T1 | [Material Icon Theme](https://open-vsx.org/extension/PKief/material-icon-theme) | 5.41.0 | The icon theme loads and applies | <span class="status available">Works</span> |
| T1 | [Rainbow CSV](https://open-vsx.org/extension/mechatroner/rainbow-csv) | 3.24.1 | CSV files get its language and it activates | <span class="status available">Works</span> |
| T1 | [ES7+ React snippets](https://open-vsx.org/extension/dsznajder/es7-react-js-snippets) | 4.4.4 | Its snippets appear in completions | <span class="status available">Works</span> |
| T2 | [YAML (Red Hat)](https://open-vsx.org/extension/redhat/vscode-yaml) | 2.0.0 | Document symbols from its language server | <span class="status available">Works</span> |
| T2 | [Prettier](https://open-vsx.org/extension/esbenp/prettier-vscode) | 12.4.0 | Format Document uses it | <span class="status available">Works</span> |
| T2 | [Even Better TOML](https://open-vsx.org/extension/tamasfe/even-better-toml) | 0.21.2 | Document symbols from its language server | <span class="status available">Works</span> |
| T3 | [GitLens](https://open-vsx.org/extension/eamodio/gitlens) | 19.8.0 | It activates and registers its commands | <span class="status available">Works</span> |
| T3 | [Todo Tree](https://open-vsx.org/extension/Gruntfuggly/todo-tree) | 0.0.215 | It activates, refreshes, and finds the ripgrep it needs | <span class="status available">Works</span> |
| T3 | [Draw.io Integration](https://open-vsx.org/extension/hediet/vscode-drawio) | 1.6.6 | A .drawio file opens in its editor | <span class="status available">Works</span> |
| T3 | [REST Client](https://open-vsx.org/extension/humao/rest-client) | 0.25.0 | Send Request appears over a request | <span class="status available">Works</span> |
| T4 | [Python Debugger](https://open-vsx.org/extension/ms-python/debugpy) | 2026.6.0 | A Python script runs under the debugger and prints | <span class="status available">Works</span> |
| T5 | [rust-analyzer](https://open-vsx.org/extension/rust-lang/rust-analyzer) | 0.3.3162 | Its Windows server starts and answers | <span class="status available">Works</span> |
| T5 | [Open Remote - SSH](https://open-vsx.org/extension/jeanp413/open-remote-ssh) | 0.6.2 | It activates (connecting to a host isn't tested) | <span class="status available">Works</span> |
<!-- compat:end -->

The suite has found two problems so far, both fixed:

- **Installing any extension failed** in alpha 0.3.0 ("Signature verification was not executed"). Fixed in 0.4.0.
- **Todo Tree doesn't start** in alpha 0.4.0, because Code-OSS 1.151 moved the ripgrep it looks for. Fixed in the next alpha. Until then, set `"todo-tree.ripgrep.ripgrep"` to `<Vedik folder>\resources\app\node_modules.asar.unpacked\@vscode\ripgrep-universal\bin\win32-x64\rg.exe`.

## Installing a .vsix

**Extensions: Install from VSIX…** in the command palette installs a downloaded `.vsix` file
directly.
