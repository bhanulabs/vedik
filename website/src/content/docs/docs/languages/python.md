---
title: Python
description: Python and FastAPI development.
sidebar:
  order: 3
---

<span class="status available">Available</span>

Microsoft's **Pylance** is licensed only for Microsoft's own products, so it isn't available in
Code-OSS-based editors. Use these from Open VSX instead:

| Extension | Purpose |
|---|---|
| **Python** (`ms-python.python`) | Interpreters, environments, testing |
| **basedpyright** (`detachhead.basedpyright`) | Type checking, completions, go to definition (Pylance's open-source counterpart) |
| **Ruff** (`charliermarsh.ruff`) | Linting and formatting |
| **Python Debugger** (`ms-python.debugpy`) | debugpy-based debugging |

Vanta works well with [uv](https://docs.astral.sh/uv/)-managed environments: select the interpreter
in `.venv` and you're set.

## Vanta extras

| Feature | Status |
|---|---|
| Tree-sitter structural selection | <span class="status available">Available</span> |
| Structural text objects in Vim mode | <span class="status available">Available</span> |
| Project index: classes, functions, methods, module attributes; relative and absolute imports | <span class="status available">Available</span> |
| `pyproject.toml`-aware import roots and installed packages | <span class="status planned">Planned · M3</span> |
| FastAPI routes as indexed, navigable symbols | <span class="status planned">Planned · M3</span> |
