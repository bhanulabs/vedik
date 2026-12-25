import * as path from 'node:path';
import * as vscode from 'vscode';

/**
 * `editor.debug` for config.ts: a facade over VS Code's debug API. The debugger of each language
 * (an extension's debug adapter) does the work. VS Code's API has no list of sessions and no
 * paused state, so a debug adapter tracker follows the DAP messages of every session: `stopped`
 * events pause a thread, run requests (`continue`, `next`…) and `continued` resume it.
 */

export interface SessionData {
	readonly id: string;
	readonly name: string;
	readonly type: string;
	readonly configuration: vscode.DebugConfiguration;
}

export interface FrameData {
	readonly id: number;
	readonly name: string;
	readonly path: string | undefined;
	readonly line: number;
	readonly column: number;
}

export interface BreakpointData {
	readonly id: string;
	readonly path: string;
	readonly line: number;
	readonly enabled: boolean;
	readonly condition: string | undefined;
	readonly hitCondition: string | undefined;
	readonly logMessage: string | undefined;
}

export type DebugControl = 'continue' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut' | 'restart';

interface DapFrame {
	id: number;
	name: string;
	line: number;
	column: number;
	source?: { path?: string };
}

const CONTROL_COMMANDS: Record<DebugControl, string> = {
	continue: 'workbench.action.debug.continue',
	pause: 'workbench.action.debug.pause',
	stepOver: 'workbench.action.debug.stepOver',
	stepInto: 'workbench.action.debug.stepInto',
	stepOut: 'workbench.action.debug.stepOut',
	restart: 'workbench.action.debug.restart',
};

/** DAP requests after which a thread runs until the next `stopped` event. */
const RUN_REQUESTS = new Set(['continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'goto', 'restartFrame']);

export function sessionData(s: vscode.DebugSession): SessionData {
	return { id: s.id, name: s.name, type: s.type, configuration: s.configuration };
}

function frameData(f: DapFrame): FrameData {
	// VS Code starts the adapter with lines and columns 1-based; the config API is 0-based.
	return { id: f.id, name: f.name, path: f.source?.path, line: Math.max(0, f.line - 1), column: Math.max(0, f.column - 1) };
}

function breakpointData(b: vscode.SourceBreakpoint): BreakpointData {
	return {
		id: b.id,
		path: b.location.uri.fsPath,
		line: b.location.range.start.line,
		enabled: b.enabled,
		condition: b.condition || undefined,
		hitCondition: b.hitCondition || undefined,
		logMessage: b.logMessage || undefined,
	};
}

export class DebugHost implements vscode.Disposable {
	readonly #sessions = new Map<string, vscode.DebugSession>();
	/** Session id → the thread that last stopped, while it's paused. */
	readonly #paused = new Map<string, number>();
	/** Session id → how many times it stopped; and the stop count when the UI last focused one of its frames. */
	readonly #stops = new Map<string, number>();
	readonly #focusedAtStop = new Map<string, number>();
	readonly #disposables: vscode.Disposable[] = [];
	readonly #onDidStart = new vscode.EventEmitter<vscode.DebugSession>();
	readonly #onDidPause = new vscode.EventEmitter<{ session: vscode.DebugSession; frame: FrameData | undefined }>();
	readonly #onDidEnd = new vscode.EventEmitter<vscode.DebugSession>();
	readonly onDidStart = this.#onDidStart.event;
	readonly onDidPause = this.#onDidPause.event;
	readonly onDidEnd = this.#onDidEnd.event;

	/** Debug configurations from config.ts, tried before launch.json's. */
	#configurations: readonly vscode.DebugConfiguration[] = [];
	#providers: vscode.Disposable[] = [];

	get configurations(): readonly vscode.DebugConfiguration[] {
		return this.#configurations;
	}

	/**
	 * Use config.ts's debug configurations. They show in Run and Debug's configuration picker,
	 * under their debugger (a dynamic provider per type), and in `pick()`.
	 */
	setConfigurations(configurations: readonly vscode.DebugConfiguration[]): void {
		this.#providers.forEach((d) => d.dispose());
		this.#configurations = configurations;
		this.#providers = [...new Set(configurations.map((c) => c.type))].map((type) =>
			vscode.debug.registerDebugConfigurationProvider(
				type,
				{ provideDebugConfigurations: () => this.#configurations.filter((c) => c.type === type).map((c) => ({ ...c })) },
				vscode.DebugConfigurationProviderTriggerKind.Dynamic,
			),
		);
	}

	/** Vedik: Start Debugging…: pick a configuration from config.ts or launch.json, and start it. */
	async pick(): Promise<boolean> {
		const folder = this.#folder();
		const launch = vscode.workspace.getConfiguration('launch', folder?.uri);
		const items: (vscode.QuickPickItem & { start?: string | vscode.DebugConfiguration })[] = [];
		if (this.#configurations.length > 0) items.push({ label: 'config.ts', kind: vscode.QuickPickItemKind.Separator });
		for (const c of this.#configurations) items.push({ label: c.name, description: c.type, start: c });
		const known = [...launch.get<vscode.DebugConfiguration[]>('configurations', []), ...launch.get<{ name: string }[]>('compounds', [])];
		if (known.length > 0) items.push({ label: 'launch.json', kind: vscode.QuickPickItemKind.Separator });
		for (const c of known) items.push({ label: c.name, description: 'type' in c ? String(c.type) : 'compound', start: c.name });
		if (items.length === 0) {
			const choice = await vscode.window.showInformationMessage(
				'No debug configurations yet. Add them to config.ts under debug.configurations, or to launch.json.',
				'Open config.ts',
				'Start Debugging (F5)',
			);
			if (choice === 'Open config.ts') await vscode.commands.executeCommand('vedik.config.open');
			if (choice === 'Start Debugging (F5)') return this.start(null, {});
			return false;
		}
		const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Start debugging' });
		if (!picked?.start) return false;
		return typeof picked.start === 'string' ? vscode.debug.startDebugging(folder, picked.start) : vscode.debug.startDebugging(folder, picked.start);
	}

	constructor() {
		for (const s of [vscode.debug.activeDebugSession].filter((s): s is vscode.DebugSession => !!s)) this.#sessions.set(s.id, s);
		this.#disposables.push(
			this.#onDidStart,
			this.#onDidPause,
			this.#onDidEnd,
			vscode.debug.onDidStartDebugSession((s) => {
				this.#sessions.set(s.id, s);
				this.#onDidStart.fire(s);
			}),
			vscode.debug.onDidTerminateDebugSession((s) => {
				this.#sessions.delete(s.id);
				this.#paused.delete(s.id);
				this.#stops.delete(s.id);
				this.#focusedAtStop.delete(s.id);
				this.#onDidEnd.fire(s);
			}),
			vscode.debug.onDidChangeActiveStackItem((item) => {
				if (item) this.#focusedAtStop.set(item.session.id, this.#stops.get(item.session.id) ?? 0);
			}),
			vscode.debug.registerDebugAdapterTrackerFactory('*', {
				createDebugAdapterTracker: (session) => ({
					onWillReceiveMessage: (m: { type?: string; command?: string }) => {
						if (m.type === 'request' && m.command && RUN_REQUESTS.has(m.command)) this.#paused.delete(session.id);
					},
					onDidSendMessage: (m: { type?: string; event?: string; body?: { threadId?: number } }) => {
						if (m.type !== 'event') return;
						if (m.event === 'stopped') {
							this.#stops.set(session.id, (this.#stops.get(session.id) ?? 0) + 1);
							this.#paused.set(session.id, m.body?.threadId ?? this.#paused.get(session.id) ?? 0);
							void this.#topFrame(session).then((frame) => this.#onDidPause.fire({ session, frame }));
						} else if (m.event === 'continued' || m.event === 'terminated' || m.event === 'exited') {
							this.#paused.delete(session.id);
						}
					},
				}),
			}),
		);
	}

	dispose(): void {
		this.#providers.forEach((d) => d.dispose());
		this.#disposables.forEach((d) => d.dispose());
	}

	// ─── sessions

	async start(configuration: string | vscode.DebugConfiguration | null, options: { noDebug?: boolean }): Promise<boolean> {
		const folder = this.#folder();
		const noDebug = options.noDebug === true;
		if (configuration === null) {
			// Like F5: the configuration selected in Run and Debug (or the language's default).
			const started = this.#nextSessionStart(30_000);
			await vscode.commands.executeCommand(noDebug ? 'workbench.action.debug.run' : 'workbench.action.debug.start');
			return started;
		}
		if (typeof configuration === 'string') {
			const own = this.configurations.find((c) => c.name === configuration);
			if (own) return vscode.debug.startDebugging(folder, own, { noDebug });
			const known = vscode.workspace.getConfiguration('launch', folder?.uri).get<vscode.DebugConfiguration[]>('configurations', []);
			const compounds = vscode.workspace.getConfiguration('launch', folder?.uri).get<{ name: string }[]>('compounds', []);
			if (![...known, ...compounds].some((c) => c.name === configuration)) {
				const names = [...this.configurations, ...known, ...compounds].map((c) => `"${c.name}"`);
				throw new Error(`No debug configuration named "${configuration}"${names.length > 0 ? ` (there are ${names.join(', ')})` : ' (launch.json has none)'}`);
			}
			return vscode.debug.startDebugging(folder, configuration, { noDebug });
		}
		return vscode.debug.startDebugging(folder, configuration, { noDebug });
	}

	async stop(options: { all?: boolean }): Promise<void> {
		if (options.all) await vscode.debug.stopDebugging();
		else if (vscode.debug.activeDebugSession) await vscode.debug.stopDebugging(vscode.debug.activeDebugSession);
	}

	async control(action: DebugControl): Promise<void> {
		const session = vscode.debug.activeDebugSession;
		if (!session) throw new Error('No debug session is running');
		// Running from now on: the request reaches the debugger a moment later, and until the next
		// `stopped` event the old frames are gone (isPaused() must not report the old pause).
		if (action !== 'pause') this.#paused.delete(session.id);
		await vscode.commands.executeCommand(CONTROL_COMMANDS[action]);
	}

	session(): SessionData | undefined {
		const s = vscode.debug.activeDebugSession;
		return s && sessionData(s);
	}

	sessions(): SessionData[] {
		return [...this.#sessions.values()].map(sessionData);
	}

	isPaused(): boolean {
		const s = vscode.debug.activeDebugSession;
		return !!s && this.#paused.has(s.id);
	}

	// ─── inspection

	async callStack(): Promise<FrameData[]> {
		const s = vscode.debug.activeDebugSession;
		const threadId = s && this.#thread(s);
		if (!s || threadId === undefined) return [];
		const response = (await s.customRequest('stackTrace', { threadId, startFrame: 0, levels: 200 })) as { stackFrames?: DapFrame[] };
		return (response.stackFrames ?? []).map(frameData);
	}

	async variables(frame: number | null): Promise<{ name: string; variables: { name: string; value: string; type: string | undefined; expandable: boolean }[] }[]> {
		const s = this.#requireSession();
		const frameId = frame ?? (await this.#focusedFrame(s));
		if (frameId === undefined) throw new Error('The debugger is not paused');
		const { scopes = [] } = (await s.customRequest('scopes', { frameId })) as { scopes?: { name: string; variablesReference: number; expensive?: boolean }[] };
		const result = [];
		for (const scope of scopes) {
			// Expensive scopes (globals, often thousands of entries) are listed without their variables.
			const vars = scope.expensive
				? []
				: (((await s.customRequest('variables', { variablesReference: scope.variablesReference })) as { variables?: { name: string; value: string; type?: string; variablesReference: number }[] }).variables ?? []);
			result.push({
				name: scope.name,
				variables: vars.map((v) => ({ name: v.name, value: v.value, type: v.type || undefined, expandable: v.variablesReference > 0 })),
			});
		}
		return result;
	}

	async evaluate(expression: string, frame: number | null): Promise<string> {
		const s = this.#requireSession();
		const frameId = frame ?? (await this.#focusedFrame(s));
		const response = (await s.customRequest('evaluate', { expression, context: 'repl', ...(frameId !== undefined ? { frameId } : {}) })) as { result?: string };
		return response.result ?? '';
	}

	// ─── breakpoints

	listBreakpoints(): BreakpointData[] {
		return vscode.debug.breakpoints.filter((b): b is vscode.SourceBreakpoint => b instanceof vscode.SourceBreakpoint).map(breakpointData);
	}

	addBreakpoint(at: { path: string | null; line: number } | null, options: { condition: string | null; hitCondition: string | null; logMessage: string | null }): BreakpointData {
		const location = this.#location(at);
		this.#removeAt(location);
		const breakpoint = new vscode.SourceBreakpoint(
			location,
			true,
			options.condition ?? undefined,
			options.hitCondition ?? undefined,
			options.logMessage ?? undefined,
		);
		vscode.debug.addBreakpoints([breakpoint]);
		return breakpointData(breakpoint);
	}

	removeBreakpoint(at: { path: string | null; line: number } | null): boolean {
		return this.#removeAt(this.#location(at));
	}

	toggleBreakpoint(at: { path: string | null; line: number } | null): boolean {
		const location = this.#location(at);
		if (this.#removeAt(location)) return false;
		vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(location)]);
		return true;
	}

	clearBreakpoints(file: string | null): void {
		const uri = file === null ? undefined : this.#uri(file).toString();
		vscode.debug.removeBreakpoints(
			vscode.debug.breakpoints.filter((b) => b instanceof vscode.SourceBreakpoint && (uri === undefined || b.location.uri.toString() === uri)),
		);
	}

	// ─── helpers

	#folder(): vscode.WorkspaceFolder | undefined {
		const active = vscode.window.activeTextEditor?.document.uri;
		return (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
	}

	#requireSession(): vscode.DebugSession {
		const s = vscode.debug.activeDebugSession;
		if (!s) throw new Error('No debug session is running');
		return s;
	}

	/** The thread to inspect: the focused one in the Call Stack view, else the one that stopped last. */
	#thread(s: vscode.DebugSession): number | undefined {
		const item = vscode.debug.activeStackItem;
		if (item && item.session.id === s.id) return item.threadId;
		return this.#paused.get(s.id);
	}

	/**
	 * The frame focused in the Call Stack view, else the top frame of the paused thread. A focus from
	 * before the latest stop is stale (its frame ids died with the step), even if the UI still shows it.
	 */
	async #focusedFrame(s: vscode.DebugSession): Promise<number | undefined> {
		const item = vscode.debug.activeStackItem;
		const current = this.#focusedAtStop.get(s.id) === (this.#stops.get(s.id) ?? 0);
		if (item instanceof vscode.DebugStackFrame && item.session.id === s.id && current) return item.frameId;
		return (await this.#topFrame(s))?.id;
	}

	async #topFrame(s: vscode.DebugSession): Promise<FrameData | undefined> {
		const threadId = this.#thread(s);
		if (threadId === undefined) return undefined;
		try {
			const response = (await s.customRequest('stackTrace', { threadId, startFrame: 0, levels: 1 })) as { stackFrames?: DapFrame[] };
			const top = response.stackFrames?.[0];
			return top && frameData(top);
		} catch {
			return undefined;
		}
	}

	#nextSessionStart(timeoutMs: number): Promise<boolean> {
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				listener.dispose();
				resolve(false);
			}, timeoutMs);
			const listener = vscode.debug.onDidStartDebugSession(() => {
				clearTimeout(timer);
				listener.dispose();
				resolve(true);
			});
		});
	}

	#uri(file: string): vscode.Uri {
		if (path.isAbsolute(file)) return vscode.Uri.file(file);
		const folder = this.#folder();
		if (!folder) throw new Error(`"${file}" is relative, and no folder is open`);
		return vscode.Uri.joinPath(folder.uri, file);
	}

	/** A breakpoint location: the given line (zero-based) in `path` or the active file; default the cursor's line. */
	#location(at: { path: string | null; line: number } | null): vscode.Location {
		const editor = vscode.window.activeTextEditor;
		if (at?.path) {
			if (typeof at.line !== 'number' || at.line < 0) throw new Error('A breakpoint needs a line (zero-based)');
			return new vscode.Location(this.#uri(at.path), new vscode.Position(at.line, 0));
		}
		if (!editor) throw new Error('No file is open in an editor');
		const line = at ? at.line : editor.selection.active.line;
		if (typeof line !== 'number' || line < 0 || line >= editor.document.lineCount) throw new Error(`Line ${line} is outside the file`);
		return new vscode.Location(editor.document.uri, new vscode.Position(line, 0));
	}

	#removeAt(location: vscode.Location): boolean {
		const uri = location.uri.toString();
		const existing = vscode.debug.breakpoints.filter(
			(b) => b instanceof vscode.SourceBreakpoint && b.location.uri.toString() === uri && b.location.range.start.line === location.range.start.line,
		);
		if (existing.length > 0) vscode.debug.removeBreakpoints(existing);
		return existing.length > 0;
	}
}
