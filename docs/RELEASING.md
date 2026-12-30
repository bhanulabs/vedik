# Releasing Vedik

Releases are GitHub releases with the Windows user installer and the macOS disk image. The steps below are for Windows; [macOS](#macos) builds on a Mac and joins at the publish step. Installed Vedik updates itself from them, through a feed on the website (ADR 0009), so the steps below must happen in this order.

1. **Commit everything.** The packaging step stamps the current commit into the app, and the update feed finds each release by its tag's commit, so they must match. `package-windows` warns about uncommitted changes.
2. **Package:** `node scripts/package-windows.mjs` (add `--skip-app` when only Vedik's own code changed, not `code-oss` or `patches/`). It writes `dist/installer/VedikUserSetup-x64-<code-oss version>.exe` and `….exe.sha256`.
3. **Test the packaged app** with `VEDIK_APP=<repo>\VSCode-win32-x64\Vedik.exe`:
   - `pnpm test:compat`, adding `--update-docs` to refresh the docs table;
   - `pnpm test:update-acceptance`;
   - `pnpm test:agents-acceptance`, `pnpm test:plugin-acceptance`, `pnpm test:debug-acceptance`, `pnpm test:flutter-acceptance`.
4. **Tag the commit you packaged** (`git tag -a vX.Y.Z-alpha.N -m "Vedik X.Y.Z-alpha.N"`) and push the tag.
5. **Publish** a pre-release with both files: `gh release create vX.Y.Z-alpha.N --prerelease --verify-tag --title … --notes-file … dist/installer/VedikUserSetup-x64-*.exe dist/installer/VedikUserSetup-x64-*.exe.sha256`
6. **Update feed:** `pnpm update-feed`. It writes `website/public/api/update/…` for every older release.
7. **Website:** point the download links at the new tag (`website/src/pages/index.astro`, `docs/start/installation.md`). Commit, push, then `pnpm website:deploy`. Installed copies see the update from this point on.
8. **Check the feed:** `curl -i https://vedik-editor.vercel.app/api/update/win32-x64-user/stable/<previous release commit>` returns the new release. The new release's own commit returns `204`.

## macOS

1. **Package** the same commit as the Windows build, on a Mac set up as in the README: `pnpm package:macos` (add `--skip-app` when only Vedik's own code changed). It builds for the Mac's own architecture and writes `dist/installer/Vedik-<arch>-<code-oss version>.dmg` and `….dmg.sha256`.
2. **Test the packaged app** with `VEDIK_APP=<repo>/VSCode-darwin-<arch>/Vedik.app/Contents/MacOS/Vedik` and the acceptance scripts above, except `test:update-acceptance`, which is Windows only.
3. **Add both files to the release:** `gh release upload vX.Y.Z-alpha.N dist/installer/Vedik-*.dmg dist/installer/Vedik-*.dmg.sha256`

The app is signed ad hoc, not with an Apple Developer ID, and isn't notarized. That has three consequences, and the release notes should mention them:

- macOS blocks the first launch of a downloaded copy. The user opens it once, then allows it under **System Settings → Privacy & Security → Open Anyway**.
- Vedik can't update itself on macOS, so the package has no `updateUrl` and `pnpm update-feed` ignores the disk image. Users download each release.
- After each update, macOS asks for the login password before the new build can use the "Vedik Safe Storage" keychain entry, because every ad hoc build has a different signature. Features that read stored secrets, such as extension sign-ins, wait until it's answered.
