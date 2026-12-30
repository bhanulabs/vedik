// Shared by the acceptance scripts: where their work folders go, and where things are inside a
// packaged Vedik (VEDIK_APP). `app` is the
// executable: VSCode-win32-x64\Vedik.exe, or VSCode-darwin-arm64/Vedik.app/Contents/MacOS/Vedik.
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Where work folders go. The profile in them holds the app's socket, whose path macOS limits to 103
 * characters; the per-user temp folder there is long enough to exceed that, and Vedik won't start.
 */
export const workRoot = process.platform === 'darwin' ? '/private/tmp' : tmpdir();

/** The app's resources/app folder. */
export const appResources = (app) => (process.platform === 'darwin' ? join(dirname(app), '..', 'Resources', 'app') : join(dirname(app), 'resources', 'app'));

/** The vedik-core extension the app ships. */
export const appCoreExtension = (app) => join(appResources(app), 'extensions', 'vedik-core');

/** The app's command-line launcher. */
export const appCli = (app) => (process.platform === 'darwin' ? join(appResources(app), 'bin', 'code') : join(dirname(app), 'bin', process.platform === 'win32' ? 'vedik.cmd' : 'vedik'));
