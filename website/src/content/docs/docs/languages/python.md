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

Vedik works well with [uv](https://docs.astral.sh/uv/)-managed environments: select the interpreter
in `.venv` and you're set.

## The Python preset

<span class="status available">Available · M7</span>

Vedik turns on its Python preset when the workspace contains a Python project: a folder with
`pyproject.toml`, `setup.py`, `Pipfile` or `requirements.txt`. It offers the four extensions above
once. Nothing is written to your project unless you ask.

The preset knows how each project runs:
- **uv:** with `uv.lock` or `[tool.uv]`, commands run through `uv run`.
- **venv:** otherwise, with the project's `.venv` or `venv` interpreter.
- **FastAPI:** when the project depends on `fastapi`, the preset finds the app (`app = FastAPI()`, preferring `main.py`; `src/` layouts work) and runs it with uvicorn.

**Leader bindings under <kbd>SPC</kbd> <kbd>m</kbd>** (in Python files):

| Keys | Action | Keys | Action |
|---|---|---|---|
| <kbd>m</kbd> <kbd>m</kbd> | All Python actions (menu) | <kbd>m</kbd> <kbd>r</kbd> | Go to FastAPI route… |
| <kbd>m</kbd> <kbd>s</kbd> | Debug the FastAPI app (else the current file) | <kbd>m</kbd> <kbd>o</kbd> | Open the API docs (`/docs`) |
| <kbd>m</kbd> <kbd>S</kbd> | Stop | <kbd>m</kbd> <kbd>n</kbd> | Run without debugging: `uvicorn --reload` (else the current file) |
| <kbd>m</kbd> <kbd>f</kbd> | Debug the current file | <kbd>m</kbd> <kbd>i</kbd> | Select interpreter |
| <kbd>m</kbd> <kbd>a</kbd> | Lint (`ruff check`) | <kbd>m</kbd> <kbd>F</kbd> | Fix lint problems (`ruff check --fix`) |
| <kbd>m</kbd> <kbd>R</kbd> | Python REPL | <kbd>m</kbd> <kbd>x</kbd> | Run a task… |
| <kbd>m</kbd> <kbd>l</kbd> | Create run configurations | | |
| <kbd>m</kbd> <kbd>t</kbd> … | **+test**: <kbd>t</kbd> at cursor, <kbd>f</kbd> file, <kbd>a</kbd> all, <kbd>l</kbd> rerun last, <kbd>d</kbd> debug at cursor (from the Python extension's test explorer), <kbd>c</kbd> `pytest` in a terminal | | |
| <kbd>m</kbd> <kbd>p</kbd> … | **+packages**: <kbd>a</kbd> add (`uv add`, or `pip install`), <kbd>s</kbd> install dependencies (`uv sync`, `pip install -r`/`-e .`, `pipenv install`) | | |

- **Debugging** uses the Python Debugger (debugpy) with the project's own interpreter. Breakpoints in your routes work the same as in VS Code.
- **Go to FastAPI route** lists every `@app.get(…)`, `@router.post(…)`… in the project, with each router's `prefix=` applied. The method, path, handler and file are all searchable.
- **The port:** uvicorn serves on port 8000, or on `UVICORN_PORT` if you set it; <kbd>m</kbd> <kbd>o</kbd> opens `/docs` on that port.
- **Run configurations** (<kbd>m</kbd> <kbd>l</kbd>) adds *FastAPI*, *Python: current file* and *pytest* to `.vscode/launch.json`. It keeps what's there, including other presets' configurations.
- **Tasks:** *Terminal → Run Task → Python* lists `uvicorn --reload`, `pytest`, `ruff check` (and `--fix`), `ruff format` and dependency install. In `tasks.json` they're `{ "type": "vedik-python", "task": "test" }`.

Turn the preset off with `"vedik.python.preset": "off"`.

## Vedik extras

| Feature | Status |
|---|---|
| Tree-sitter structural selection | <span class="status available">Available</span> |
| Structural text objects in Vim mode | <span class="status available">Available</span> |
| Project index: classes, functions, methods, module attributes; relative and absolute imports | <span class="status available">Available</span> |
| `pyproject.toml`-aware import roots (setuptools, Poetry, Hatch, Pyright `extraPaths`) and declared packages installed in the project's venv | <span class="status available">Available · M3</span> |
