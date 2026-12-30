# Merging upstream Code-OSS

Vedik pins a Code-OSS release tag (the `code-oss` submodule; see ADR 0001) and moves to the newest release **monthly**, soon after Microsoft publishes it. Vedik's changes to Code-OSS are only the patches in `patches/` (listed in `docs/fork-patches.md`) and the product overlay in `product/product.json`. A merge is therefore "move the submodule, re-apply the patches". It's never a git merge of two histories.

## Early warning

- **`node scripts/upstream-check.mjs [ref]`** checks every patch against any upstream branch or tag (default `main`) without touching the working copy. Each patch gets one result:
  - `applies`: applies cleanly.
  - `3-way`: applies with a three-way merge. Regenerate it when you move to that ref.
  - `CONFLICT`: upstream changed the same lines, so the patch needs real work.
  - `obsolete`: upstream already contains the change; delete the patch.

  The script also lists which of a patch's files changed upstream. Even when a patch applies, read those diffs: a patch can apply cleanly and still be wrong if upstream changed what the code around it means.
- **The `Upstream` GitHub workflow** runs every Monday. It runs the same check against `main`, then compiles Code-OSS at `main` with the patches applied. Run it by hand for a release branch before the release is out: `gh workflow run upstream.yml -f ref=release/1.152`.

## The monthly merge

Run this from the repo root, with `. .\scripts\dev-env.ps1` loaded. `X` is the new tag, for example `1.152.0`.

1. **Check:** run `node scripts/upstream-check.mjs X`.
2. **Move the submodule.** Discarding the applied patches is safe, because `patches/` and `product/` recreate them.
   ```powershell
   git -C code-oss checkout -- .
   git -C code-oss fetch --depth=1 origin refs/tags/X:refs/tags/X
   git -C code-oss checkout X
   ```
3. **Patches:** run `node scripts/apply-patches.mjs`.
   - **A patch that doesn't apply:** run `git -C code-oss apply --3way ..\patches\<name>`, resolve the conflict markers, then write the patch again from the result: `git -C code-oss diff -- <its files> > patches\<name>`.
   - **Check:** run `node scripts/apply-patches.mjs` again, and every patch must report `already applied`.
4. **Product and dependencies:** `node scripts/apply-product.mjs`, then `pnpm install` and `pnpm run compile` in `code-oss`.
5. **Upstream changes to read:**
   - **Release notes:** look for changes to things Vedik depends on: extension APIs `vedik-core` uses, the updater, the extension gallery, Copilot/Chat defaults (patch 0004), signature verification (patch 0007), the welcome page (patch 0005), and moved binaries such as ripgrep.
   - **`product.json`:** new keys may need a Vedik value in `product/product.json`, for example new Microsoft service URLs that Vedik should leave empty.
   - **`extensionEnabledApiProposals`:** if a proposed API was finalized or renamed, update or remove its entry.
6. **Test the dev build:** `pnpm exec vitest run`, then the acceptance suites: `pnpm test:compat`, `test:agents-acceptance`, `test:plugin-acceptance`, `test:debug-acceptance`, `test:flutter-acceptance`.
7. **Package a full build** (not `--skip-app`): `node scripts/package-windows.mjs`. Run the suites again with `VEDIK_APP`, plus `pnpm test:update-acceptance`.
8. **Update the version everywhere:**
   - `docs/fork-patches.md` ("Upstream pin") and ADR 0001.
   - The roadmap's M0 row.
   - Comments that name 1.151, such as `scripts/package-windows.mjs` (ripgrep).
   - The installer is named after the Code-OSS version (`VedikUserSetup-x64-X.exe`). Update the download links when you release: `website/src/pages/index.astro`, `website/.../start/installation.md`.
9. **Commit** the submodule pointer, the patches and the docs in one commit ("Code-OSS X"). Then release as usual (`docs/RELEASING.md`). Users on the previous release get it through auto-update.

## When upstream is between releases

Stay on the release tag. Point releases (X.Y.1, X.Y.2) are bug and security fixes: take them as soon as they come out, with the same steps. Don't pin `main`: it isn't tested as a product, and Microsoft builds it as Insiders only.
