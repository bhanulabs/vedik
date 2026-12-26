---
title: TypeScript & JavaScript
description: TypeScript, TSX and JavaScript support.
sidebar:
  order: 2
---

<span class="status available">Available</span>

TypeScript and JavaScript work out of the box with Code-OSS's built-in language features
(tsserver): completions, diagnostics, go to definition, rename, refactors and organize imports.
Debugging Node.js uses the built-in JavaScript debugger.

## Vedik extras

| Feature | Status |
|---|---|
| Tree-sitter structural selection (`.ts`, `.tsx`, `.js`, `.jsx`) | <span class="status available">Available</span> |
| Structural text objects in Vim mode | <span class="status available">Available</span> |
| Project index: symbols, relative imports | <span class="status available">Available</span> |
| Project index: `tsconfig`/`jsconfig` `paths` and `baseUrl`, workspace package imports (resolved to their sources) | <span class="status available">Available · M3</span> |
| Find Usages, call/type hierarchy from the index | <span class="status available">Available</span> |

Recommended extensions from Open VSX: **ESLint** (`dbaeumer.vscode-eslint`) and **Prettier**
(`esbenp.prettier-vscode`).

## The Node.js preset

<span class="status available">Available · M7</span>

Every folder with a `package.json` is a Node.js project to Vedik's Node.js preset.
- **Package manager:** from `packageManager` or the nearest lockfile: pnpm, yarn, bun or npm.
- **Framework and URL:** from the dependencies (React, Next.js, Vite, Astro, Remix, SvelteKit, Nuxt, Angular, Create React App), and with it the dev server's URL. A `--port` or `PORT=` in the script overrides it.
- **Extensions:** it offers ESLint, Prettier and the Vitest explorer, once, to projects that use them.

**Leader bindings under <kbd>SPC</kbd> <kbd>m</kbd>** (in that project's files):

| Keys | Action | Keys | Action |
|---|---|---|---|
| <kbd>m</kbd> <kbd>m</kbd> | All Node.js actions (menu) | <kbd>m</kbd> <kbd>r</kbd> | Run a package.json script… |
| <kbd>m</kbd> <kbd>s</kbd> | Start the dev server (`dev`, `start` or `serve`) | <kbd>m</kbd> <kbd>S</kbd> | Stop it, and its debug sessions |
| <kbd>m</kbd> <kbd>d</kbd> | Debug the dev server (server code) | <kbd>m</kbd> <kbd>b</kbd> | Debug the page in Edge (Chrome on macOS and Linux) |
| <kbd>m</kbd> <kbd>o</kbd> | Open the dev server in the browser | <kbd>m</kbd> <kbd>B</kbd> | Build |
| <kbd>m</kbd> <kbd>a</kbd> | Lint (the `lint` script, else ESLint) | <kbd>m</kbd> <kbd>T</kbd> | Type-check (a `typecheck` script, else `tsc --noEmit`) |
| <kbd>m</kbd> <kbd>l</kbd> | Create run configurations | | |
| <kbd>m</kbd> <kbd>t</kbd> … | **+test**: <kbd>t</kbd> at cursor, <kbd>f</kbd> file, <kbd>a</kbd> all, <kbd>l</kbd> rerun last, <kbd>d</kbd> debug at cursor (from Vitest's or Jest's test explorer), <kbd>c</kbd> the `test` script | | |
| <kbd>m</kbd> <kbd>p</kbd> … | **+packages**: <kbd>i</kbd> install, <kbd>a</kbd> add, <kbd>d</kbd> add as dev dependency | | |

- **Debug the dev server** runs the dev script in a JavaScript Debug Terminal, so breakpoints in server code work: Next.js route handlers and server components, Express, Vite plugins.
- **Debug the page** starts the dev server if it isn't up, waits until it answers, then opens the page under the debugger. Breakpoints in your React components then work.
- **Run configurations** (<kbd>m</kbd> <kbd>l</kbd>) adds *dev (debug)*, *Browser* and *Node: current file* to `.vscode/launch.json`. It keeps what's there.
- **Tasks:** *Terminal → Run Task → Node.js* lists every package.json script, run with the project's package manager, plus install and type-check. In `tasks.json`, a script is `{ "type": "vedik-node", "task": "script:dev" }`.

Turn the preset off with `"vedik.node.preset": "off"`.
