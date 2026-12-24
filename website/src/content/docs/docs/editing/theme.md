---
title: Color theme
description: Vedik's own theme, designed to stay easy on the eyes through long sessions.
sidebar:
  order: 5
---
<span class="status available">Available</span>

Vedik ships its own dark theme, **Vedik**, and uses it by default. It starts from Mariana, Sublime
Text's color scheme, and is tuned to stay easy on the eyes through a long day:

- **A dim slate background, never black.** The editor is `#222831`, and the side bar, tabs and status
  bar are a step darker, so your eye rests on the code. Pure black and pure white are avoided: very
  high contrast tires the eyes and makes text appear to glow.
- **Every syntax color has the same brightness.** The colors are picked in OKLCH, a color space
  where lightness matches how bright a color looks, so no token outshines another and only the hue
  tells them apart. All of them are soft rather than saturated.
- **Readable, not loud.** Code text has a contrast of about 10:1 against the background, and every
  syntax color is between 7:1 and 10:1. Comments are dimmer, but still meet WCAG AA (4.5:1).
- **Italics only where they carry meaning:** comments, parameters, `this`/`self`, and decorators.

| Color | Used for |
|---|---|
| Lavender | Keywords: `if`, `return`, `const`, `class`, `import` |
| Aqua | Where a function or method is defined |
| Sky blue | Calls to functions and methods |
| Wheat | Types, classes, interfaces |
| Peach, italic | Parameters, everywhere they're used |
| Apricot | Numbers, constants, enum members, `true`/`null` |
| Sage green | Strings |
| Rose, italic | `this`, `self`, `super` |
| Soft cyan | Operators |
| Gray | Punctuation and comments |

Language servers (TypeScript, Dart, Python) add semantic colors on top of the grammar. For example,
a parameter keeps its color on every line where it's used, not only where it's declared. Bracket
pairs alternate between three quiet tints instead of a rainbow.

## Changing it

Pick another theme with **Preferences: Color Theme** (`Ctrl+K Ctrl+T`). **Mariana**, Sublime Text's
own color scheme, is built in too:

```json
{ "workbench.colorTheme": "Mariana" }
```

Every theme from VS Code and from Open VSX works. To change a few colors, use
`workbench.colorCustomizations` and `editor.tokenColorCustomizations` with `"[Vedik]"`.

## Working on the theme

The theme is generated: edit `scripts/build-theme.mjs` and run `pnpm theme`. The script prints each
color's contrast and fails if one leaves its range.
