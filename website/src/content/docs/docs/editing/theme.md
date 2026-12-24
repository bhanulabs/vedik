---
title: Color theme
description: Vanta uses Mariana, Sublime Text's color scheme, by default.
sidebar:
  order: 5
---
<span class="status available">Available</span>

Vanta's default dark theme is **Mariana**, the color scheme Sublime Text uses by default. It has a
slate-blue background (`#303841`), pink italic keywords, teal function names, blue calls, orange
types and parameters, and green strings.

The code colors use Mariana's own palette and token rules. The rest of the window (side bar, tabs,
status bar, panels) uses the same palette, a shade darker than the editor.

Sublime Text's grammars and VS Code's grammars don't always give code the same scope names. Vanta
uses VS Code's grammars, so the theme also gives their scopes Mariana's colors: function calls,
`new`/`typeof`, and brackets. Brackets are white, as in Sublime, so bracket pair colors are off in
this theme. Semantic highlighting is off too, so a language server doesn't recolor the code.

## Changing it

Pick another theme with **Preferences: Color Theme** (`Ctrl+K Ctrl+T`), or set it in `settings.json`:

```json
{ "workbench.colorTheme": "Dark 2026" }
```

Every theme from VS Code and from Open VSX works. To change a few of Mariana's colors, use
`workbench.colorCustomizations` and `editor.tokenColorCustomizations` with `"[Mariana]"`.
