# ADR 0007: Native plugins run in their own process with declared, consented permissions

- Status: Accepted
- Date: 2026-12-25

## Context

M5 adds native plugins: third-party code written against the same `Editor` API as `config.ts`
(ADR 0003). User config is trusted code, but a plugin someone else wrote isn't. VS Code extensions
already run in Code-OSS's extension host with full Node access, and Vedik keeps them unchanged.
Native plugins should be able to do less unless you allow more, and that should hold even if the
plugin's code misbehaves.

The Node bundled with Vedik's Electron (Node 24.22.3) supports the permission model under
`ELECTRON_RUN_AS_NODE` (checked 2026-12-25): `--permission`, `--allow-fs-read`, `--allow-fs-write`
and `--allow-child-process`. Workers, addons, WASI and the inspector are off unless allowed. It
has no network flag (`--allow-net` is rejected).

## Decision

- **Shape.** A plugin is a folder with a `package.json` that has a `vedik` field: `id`,
  `apiVersion` (1), `permissions` and `main`. Its entry exports
  `definePlugin({ commands, keymaps, hooks, activate, deactivate })`. Command ids start with
  `<id>.`.
- **Sources.** Folders in `~/.vedik/plugins/`, plus config.ts `plugins`: npm packages in
  `~/.vedik/node_modules`, or paths. Workspace plugins and a registry come later.
- **Permissions:** `commands.register`, `commands.execute`, `workspace.read`, `workspace.write`,
  `terminal.execute`, `network.request` and `debug`. `ui.register` and `configuration.read` from
  the plan wait for the APIs they would gate. No permission name is added before it gates
  something.
- **Consent.** On first load, a modal dialog shows the plugin's name, version, folder, and a
  sentence per permission. Allow is stored per plugin id and folder. A new version asks again only
  if it wants more. Don't Allow is remembered until you allow the plugin from the Plugins menu.
- **One process per plugin.** Each plugin runs in its own process, reusing the config host and its
  typed RPC with a `plugin` load mode that runs `activate` (10 s limit) and `deactivate`. The
  process is started with permission-model flags derived from the grant:
  - **read:** its folder, the host script, its bundle and its storage folder, plus the workspace
    with `workspace.read` or `workspace.write`;
  - **write:** its storage folder, plus the workspace with `workspace.write`;
  - **child processes:** only with `terminal.execute`.
- **The editor is the trust boundary.** The plugin's process runs its code, so the editor checks
  everything the process sends:
  - every `Editor` API call against a table, `METHOD_PERMISSION`, that maps every method to its
    permission or none. It's a `Record` over the method union, so a new method doesn't compile
    until it's classified;
  - the declared contributions: commands are the plugin's own; key bindings to other commands
    need `commands.execute`; each hook needs its permission; leader, syntax, debug configurations
    and plugins are only for config.ts.
- **Network.** Without `network.request`, the plugin process replaces `net.Socket#connect`,
  `net.Server#listen`, UDP `bind` and `send`, `fetch` and `WebSocket` before the plugin's code
  loads. This is documented as best effort, until Node gains a network flag.
- **Failure isolation.** A crash or a failed load stops only that plugin. Nothing restarts it
  automatically; the Plugins menu shows the reason and offers Reload.

## Consequences

- **A permission does what its name says.** The checks happen in the editor and in Node, not in
  code the plugin could change.
- **The limits are documented, not hidden:**
  - `commands.execute` and `terminal.execute` are effectively full access;
  - Node calls its permission model a seat belt, not a sandbox against code written to escape it;
  - the network guard runs in-process.

  Stronger isolation (an OS sandbox, a registry with review) remains possible for marketplace
  plugins later.
- **About 40 MB of memory per plugin process.** That's fine for a handful of plugins. Sharing a
  process would be the next step if people run many.
- **VS Code compatibility is unchanged:** extensions keep the full extension host, and they're
  how a plugin goes beyond these permissions. Vedik's exports, available to extensions, can manage
  plugins, but extensions are trusted code already.
