# ADR 0009: Auto-update from GitHub releases through a static feed

- Status: Accepted
- Date: 2026-12-26
- Context: PLAN M7 (auto-update)

## Context

Code-OSS has a complete Windows updater. It checks for updates, downloads in the background, verifies a SHA-256, installs in the background, and finishes with "Restart to Update" (Inno Setup plus `inno_updater.exe`). It's off unless `product.json` has an `updateUrl`, a `commit` and a `quality`. Vedik had none of the three, so every install stayed on the version it was installed with: 0.3.0 users never learned that extension installs were broken.

The updater asks `<updateUrl>/api/update/<platform>/<quality>/<commit>`. It expects `204` for "up to date", or JSON `{ version: <commit>, productVersion, url, sha256hash, timestamp }`.

## Decision

- **Releases stay the source of truth.** A release is a GitHub release with the installer and its `.sha256` (both from `package-windows`).
- **The feed is static files on the website,** written by `scripts/update-feed.mjs` after each release:
  - one file per older release's commit, at `api/update/win32-x64-user/stable/<commit>`, naming the newest release;
  - a website rule answers `204` for every other path, the newest release's commit included.

  There's no server code, no GitHub API call per check and no rate limit. A self-built Vedik, whose commit isn't a release, is never offered a "downgrade".
- **Packaging stamps the app's `product.json`** with `commit` (the Vedik commit), `quality: "stable"` and `updateUrl` (the website).
  - **Only the app's copy:** the setup task reads `quality` from `code-oss/product.json`, and for `stable` it would package Microsoft's Explorer appx.
  - **`stable` on purpose:** Code-OSS treats any non-stable quality, none included, as "prefer pre-release extensions".
  - **Tagging:** releases must be tagged at the packaged commit (`docs/RELEASING.md`).
- **Fork patch 0008:** the update download folder is named after the product (`%TEMP%\vedik-stable-user-x64`). Upstream hard-codes `vscode-`, so Vedik and VS Code would delete each other's downloaded updates.
- **Unchanged from upstream:** the updater itself, background updates, and `update.mode` (`default`, `start`, `manual`, `none`).

## Consequences

- **The first update is manual.** Updates start with the first release packaged this way. 0.3 and 0.4 have no update URL, so their users must install once by hand.
- **Testing:** `pnpm test:update-acceptance` runs a copy of the packaged app against a local fake feed. It checks the request, the download, the checksum, the cache folder and "ready". It doesn't run the downloaded installer; a real update between two releases should still be tried by hand.
- **Unsigned updates:** SmartScreen doesn't see installers downloaded by the updater, but signing (also M7) is still wanted.
- **Known wording:** the `update.mode` setting's description still says updates come "from a Microsoft online service". The release-notes view for an update fetches from code.visualstudio.com, then falls back to an error, because Vedik sets no `releaseNotesUrl`.
- **Channel:** pre-releases count, so alpha users get every alpha. A stable channel would need a second feed path, for example `quality: "stable"` against `quality: "insider"`.
