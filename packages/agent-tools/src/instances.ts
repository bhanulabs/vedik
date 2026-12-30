// How the bridge finds the Vedik window to ask. Each window writes a file into a shared folder
// (`~/.vedik/run`): its process id, the local port and token of its tool server, and its folders.
// The bridge starts in the agent's project folder and picks the window that has it open.
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

export interface VedikInstance {
	readonly pid: number;
	readonly port: number;
	readonly token: string;
	/** Absolute paths of the window's workspace folders. */
	readonly folders: readonly string[];
	/** When the window last had focus (ms since the epoch): breaks ties. */
	readonly focusedAt: number;
	readonly version?: string;
}

export const instanceFile = (dir: string, pid: number) => join(dir, `${pid}.json`);

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// EPERM: it exists, but belongs to someone else.
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** The windows whose files are in `dir` and whose processes are still running. */
export function readInstances(dir: string, alive: (pid: number) => boolean = isAlive): VedikInstance[] {
	let names: string[];
	try {
		names = readdirSync(dir).filter((n) => /^\d+\.json$/.test(n));
	} catch {
		return [];
	}
	const list: VedikInstance[] = [];
	for (const name of names) {
		try {
			const value = JSON.parse(readFileSync(join(dir, name), 'utf8')) as VedikInstance;
			if (typeof value.pid === 'number' && typeof value.port === 'number' && typeof value.token === 'string' && Array.isArray(value.folders) && alive(value.pid)) list.push(value);
		} catch {
			// Being written, or not ours.
		}
	}
	return list;
}

function contains(folder: string, path: string, platform: string): boolean {
	const p = platform === 'win32' ? win32 : posix; // win32 compares case-insensitively
	const rel = p.relative(folder, path);
	return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/**
 * The window for an agent working in `cwd`: the one with the deepest folder containing it (the most
 * recently focused on a tie). With none, the most recently focused window, marked `matched: false`.
 */
export function pickInstance(list: readonly VedikInstance[], cwd: string, platform: string = process.platform): { instance: VedikInstance; matched: boolean } | undefined {
	let best: { instance: VedikInstance; depth: number } | undefined;
	for (const instance of list) {
		const depth = Math.max(-1, ...instance.folders.filter((f) => contains(f, cwd, platform)).map((f) => f.length));
		if (depth < 0) continue;
		if (!best || depth > best.depth || (depth === best.depth && instance.focusedAt > best.instance.focusedAt)) best = { instance, depth };
	}
	if (best) return { instance: best.instance, matched: true };
	const recent = [...list].sort((a, b) => b.focusedAt - a.focusedAt)[0];
	return recent ? { instance: recent, matched: false } : undefined;
}
