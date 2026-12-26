# Releasing Vedik (Windows)

Releases are GitHub releases with the user installer. Installed Vedik updates itself from them, through a feed on the website (ADR 0009), so the steps below must happen in this order.

1. **Commit everything.** The packaging step stamps the current commit into the app, and the update feed finds each release by its tag's commit, so they must match. `package-windows` warns about uncommitted changes.
2. **Package:** `node scripts/package-windows.mjs` (add `--skip-app` when only Vedik's own code changed, not `code-oss` or `patches/`). It writes `dist/installer/VedikUserSetup-x64-<code-oss version>.exe` and `….exe.sha256`.
3. **Test the packaged app** with `VEDIK_APP=<repo>\VSCode-win32-x64\Vedik.exe`:
   - `pnpm test:compat`, adding `--update-docs` to refresh the docs table;
   - `pnpm test:update-acceptance`;
   - `pnpm test:ai-acceptance`, `pnpm test:plugin-acceptance`, `pnpm test:debug-acceptance`, `pnpm test:flutter-acceptance`.
4. **Tag the commit you packaged** (`git tag -a vX.Y.Z-alpha.N -m "Vedik X.Y.Z-alpha.N"`) and push the tag.
5. **Publish** a pre-release with both files: `gh release create vX.Y.Z-alpha.N --prerelease --verify-tag --title … --notes-file … dist/installer/VedikUserSetup-x64-*.exe dist/installer/VedikUserSetup-x64-*.exe.sha256`
6. **Update feed:** `pnpm update-feed`. It writes `website/public/api/update/…` for every older release.
7. **Website:** point the download links at the new tag (`website/src/pages/index.astro`, `docs/start/installation.md`). Commit, push, then `pnpm website:deploy`. Installed copies see the update from this point on.
8. **Check the feed:** `curl -i https://vedik-editor.vercel.app/api/update/win32-x64-user/stable/<previous release commit>` returns the new release. The new release's own commit returns `204`.
