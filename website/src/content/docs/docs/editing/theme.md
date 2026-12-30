---
title: Color theme
description: Vedik's own theme, designed to stay easy on the eyes through long sessions.
sidebar:
  order: 5
---
<span class="status available">Available</span>

Vedik ships its own dark theme, **Vedik**, and uses it by default. Its layout follows VS Code's
Dark 2026 theme, in warm earth tones, and it is tuned to stay easy on the eyes through a long day:

- **The code sits on the darkest surface.** The editor is `#191512`, a deep charcoal with a little
  earth in it. The side bar, title bar, status bar and panel are a step lighter, and menus and
  popups a step lighter again. Thin borders outline each part, and list selection is a soft tint
  rather than a color. Pure black and pure white are avoided: very high contrast tires the eyes and
  makes text appear to glow.
- **Earthy, not neon.** Text is a soft cream, and the syntax colors are natural ones: coral, teal,
  ochre, sage, amber, sand. One accent, a muted sage, is used sparingly: for selection, focus, the
  active tab, buttons and badges. The status bar stays uncolored.
- **Each color has one job.** Variables and operators stay neutral, so most code recedes. Functions
  are teal, so behavior is easy to find; types are warm yellow, so structure is easy to see; keywords
  are coral; strings are sage; comments are muted, visible but secondary.
- **Every syntax color has the same brightness.** The colors are picked in OKLCH, a color space
  where lightness matches how bright a color looks, so no token outshines another and only the hue
  tells them apart. All of them are soft rather than saturated.
- **Readable, not loud.** Code text has a contrast of about 11:1 against the background, and every
  syntax color is between 8:1 and 11:1. Comments are dimmer, but still meet WCAG AA (4.5:1).
- **Italics only where they carry meaning:** comments, parameters, `this`/`self`, and decorators.

| Color | Used for |
|---|---|
| Cream | Variables and properties |
| Coral | Keywords: `if`, `return`, `const`, `class`, `import` |
| Bright teal | Where a function or method is defined |
| Teal | Calls to functions and methods |
| Warm yellow | Types, classes, interfaces |
| Sand, italic | Parameters, everywhere they're used |
| Amber | Numbers, constants, enum members, `true`/`null` |
| Sage green | Strings |
| Heather, italic | `this`, `self`, `super` |
| Olive-gray, italic | Comments |
| Warm gray | Operators and punctuation |

Language servers (TypeScript, Dart, Python) add semantic colors on top of the grammar. For example,
a parameter keeps its color on every line where it's used, not only where it's declared. Bracket
pairs alternate between three quiet tints instead of a rainbow.

## Changing it

Pick another theme with **Preferences: Color Theme** (`Ctrl+K Ctrl+T`), or set it in settings:

```json
{ "workbench.colorTheme": "Dark Modern" }
```

Every theme from VS Code and from Open VSX works. To change a few colors, use
`workbench.colorCustomizations` and `editor.tokenColorCustomizations` with `"[Vedik]"`.

## Working on the theme

The theme is generated: edit `scripts/build-theme.mjs` and run `pnpm theme`. The script prints each
color's contrast and fails if one leaves its range.
