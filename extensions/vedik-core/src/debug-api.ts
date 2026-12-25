import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CallSite } from '@vedik/syntax-engine';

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

/** Finds the calls on a line of a document (tree-sitter), for Smart Step Into. */
export type CallSitesOnLine = (document: vscode.TextDocument, line: number) => Promise<CallSite[] | undefined>;

/** A Smart Step Into choice: a DAP step-in target, or a call found in the source. */
interface StepTarget {
	readonly label: string;
	readonly description?: string;
	/** The adapter's target id (`stepInTargets`), when the debugger offers targets. */
	readonly targetId?: number;
	/** The call in source, when Vedik steps to it itself. */
	readonly call?: CallSite;
	/** Where to highlight it in the editor. */
	readonly range?: vscode.Range | undefined;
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

const words = (s: string) => s.split(/[^\w$]+/).filter(Boolean);

/** Whether a stack frame is the called function: `load` matches `Repo.load`, `global.load`, `load`. */
function frameNamed(frame: FrameData, call: CallSite): boolean {
	const parts = words(frame.name);
	if (parts.includes(call.name)) return true;
	// A constructor without a body of its own runs field initializers: Dart `Foo.<init>`, JS `Foo`.
	return call.constructor && parts.some((p) => call.callee.split(/\W+/).includes(p) && /^_?[A-Z]/.test(p));
}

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
	readonly #stopListeners = new Set<(sessionId: string) => void>();
	readonly #onDidStart = new vscode.EventEmitter<vscode.DebugSession>();
	readonly #onDidPause = new vscode.EventEmitter<{ session: vscode.DebugSession; frame: FrameData | undefined }>();
	readonly #onDidEnd = new vscode.EventEmitter<vscode.DebugSession>();
	readonly onDidStart = this.#onDidStart.event;
	readonly onDidPause = this.#onDidPause.event;
	readonly onDidEnd = this.#onDidEnd.event;

	/** Set by the syntax service once it's ready. */
	callSites: CallSitesOnLine | undefined;
	/** While Smart Step Into steps on its own, its intermediate stops aren't reported to hooks. */
	#smartStepping = false;
	readonly #highlight = vscode.window.createTextEditorDecorationType({
		borderWidth: '1px',
		borderStyle: 'solid',
		borderColor: new vscode.ThemeColor('debugIcon.stepIntoForeground'),
		borderRadius: '2px',
	});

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
			this.#highlight,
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
							if (!this.#smartStepping) {
								void this.#pauseFrame(session).then((frame) => {
									// No stack: a stop the adapter resumed by itself (Dart pauses each isolate at start
									// to set breakpoints). The user never saw it, so it isn't a pause.
									if (frame) this.#onDidPause.fire({ session, frame });
								});
							}
							this.#stopListeners.forEach((l) => l(session.id));
						} else if (m.event === 'continued' || m.event === 'terminated' || m.event === 'exited') {
							this.#paused.delete(session.id);
						}
					},
				}),
			}),
		);
	}

	/** The top frame of a stop; a moment later once more if the stack can't be read yet. */
	async #pauseFrame(session: vscode.DebugSession): Promise<FrameData | undefined> {
		const stop = this.#stops.get(session.id);
		const frame = await this.#topFrame(session);
		if (frame) return frame;
		await new Promise((r) => setTimeout(r, 300));
		// Stopped again meanwhile: that stop reports itself.
		if (!this.#paused.has(session.id) || this.#stops.get(session.id) !== stop) return undefined;
		return this.#topFrame(session);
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

	// ─── smart step into

	/**
	 * Step into one of the calls on the paused line: picked from a list (highlighted in the editor
	 * as you move through it), or `name` without asking. Uses the debugger's step-in targets when
	 * it has them; otherwise finds the calls with tree-sitter and steps in, and out of the calls it
	 * didn't want, until it's in the chosen one. Resolves true once it's there.
	 */
	async smartStepInto(name?: string | null): Promise<boolean> {
		const session = this.#requireSession();
		const threadId = this.#thread(session);
		if (threadId === undefined || !this.#paused.has(session.id)) throw new Error('The debugger is not paused');
		const stack = await this.callStack();
		const frame = stack[0] && (await this.#focusedFrameData(session, stack));
		if (!frame) throw new Error('The debugger is not paused');
		const document = frame.path ? await vscode.workspace.openTextDocument(frame.path).then((d) => d, () => undefined) : undefined;

		const targets = await this.#targets(session, frame, document);
		if (targets.length === 0) {
			if (name) throw new Error(`No call to step into on this line`);
			await this.control('stepInto');
			return true;
		}
		const target = name ? this.#targetNamed(targets, name) : targets.length === 1 ? targets[0] : await this.#pickTarget(targets, document, frame);
		if (!target) return false;
		if (target.targetId !== undefined) {
			this.#paused.delete(session.id);
			const stopped = this.#nextStop(session.id);
			await session.customRequest('stepIn', { threadId, targetId: target.targetId });
			return stopped;
		}
		return this.#stepTo(session, threadId, target.call!, stack.length, frame);
	}

	/**
	 * The calls on the frame's line, in the order they run: found in the source, each with the
	 * debugger's step-in target when it offers one (debuggers often list only some calls, e.g.
	 * js-debug leaves out the outer call of `f(g(), h())`). Targets with no call found in the
	 * source (a language Vedik doesn't parse) come after.
	 */
	async #targets(session: vscode.DebugSession, frame: FrameData, document: vscode.TextDocument | undefined): Promise<StepTarget[]> {
		const calls = document && this.callSites ? ((await this.callSites(document, frame.line)) ?? []) : [];
		let adapterTargets: { id: number; label: string; line?: number; column?: number; endLine?: number; endColumn?: number }[] = [];
		try {
			const response = (await session.customRequest('stepInTargets', { frameId: frame.id })) as { targets?: typeof adapterTargets };
			adapterTargets = response.targets ?? [];
		} catch {
			// The debugger has no step-in targets: Vedik steps to each call itself.
		}
		const unmatched = [...adapterTargets];
		const fromCalls: StepTarget[] = calls.map((call) => {
			const i = unmatched.findIndex((t) => words(t.label).includes(call.name));
			const adapter = i >= 0 ? unmatched.splice(i, 1)[0] : undefined;
			return {
				label: call.callee,
				...(call.constructor ? { description: 'constructor' } : {}),
				call,
				...(adapter ? { targetId: adapter.id } : {}),
				range: document && new vscode.Range(document.positionAt(call.range.start), document.positionAt(call.range.end)),
			};
		});
		const onlyAdapter: StepTarget[] = unmatched.map((t) => ({
			label: t.label,
			targetId: t.id,
			range: t.line !== undefined && t.column !== undefined
				? new vscode.Range(t.line - 1, t.column - 1, (t.endLine ?? t.line) - 1, (t.endColumn ?? t.column) - 1)
				: undefined,
		}));
		return [...fromCalls, ...onlyAdapter];
	}

	#targetNamed(targets: readonly StepTarget[], name: string): StepTarget {
		const found =
			targets.find((t) => t.label === name || t.call?.callee === name) ??
			targets.find((t) => t.call?.name === name || words(t.label).includes(name));
		if (!found) throw new Error(`No call to "${name}" on this line (there are ${targets.map((t) => `"${t.label}"`).join(', ')})`);
		return found;
	}

	async #pickTarget(targets: readonly StepTarget[], document: vscode.TextDocument | undefined, frame: FrameData): Promise<StepTarget | undefined> {
		const editor = document && vscode.window.visibleTextEditors.find((e) => e.document === document);
		const pick = vscode.window.createQuickPick<vscode.QuickPickItem & { target: StepTarget }>();
		pick.title = 'Smart Step Into';
		pick.placeholder = 'Step into which call?';
		pick.items = targets.map((target) => ({ label: target.label, ...(target.description ? { description: target.description } : {}), target }));
		// The first call not yet passed on the line.
		const next = pick.items.find((i) => !i.target.range || i.target.range.end.isAfter(new vscode.Position(frame.line, frame.column)));
		if (next) pick.activeItems = [next];
		const show = (items: readonly { target: StepTarget }[]) => {
			const range = items[0]?.target.range;
			editor?.setDecorations(this.#highlight, range ? [range] : []);
		};
		pick.onDidChangeActive(show);
		show(pick.activeItems);
		try {
			return await new Promise<StepTarget | undefined>((resolve) => {
				pick.onDidAccept(() => resolve(pick.selectedItems[0]?.target ?? pick.activeItems[0]?.target));
				pick.onDidHide(() => resolve(undefined));
				pick.show();
			});
		} finally {
			editor?.setDecorations(this.#highlight, []);
			pick.dispose();
		}
	}

	/**
	 * Step into `call` without debugger help: step in; in another function, step out and in again;
	 * stop once in a function named like the call, or when execution leaves the line.
	 */
	async #stepTo(session: vscode.DebugSession, threadId: number, call: CallSite, depth: number, from: FrameData): Promise<boolean> {
		this.#smartStepping = true;
		try {
			for (let attempt = 0; attempt < 50; attempt++) {
				if (!(await this.#step(session, 'stepIn', threadId))) return false;
				let stack = await this.callStack();
				if (stack.length > depth) {
					if (frameNamed(stack[0]!, call)) return true;
					// Another call (an argument, a getter…): back out to the line and try the next one.
					while (stack.length > depth) {
						if (!(await this.#step(session, 'stepOut', threadId))) return false;
						stack = await this.callStack();
					}
				}
				const top = stack[0];
				if (!top || stack.length < depth || top.line !== from.line || top.path !== from.path) {
					void vscode.window.showInformationMessage(`Smart Step Into: ${call.callee} wasn't called from that line`);
					return false;
				}
			}
			return false;
		} finally {
			this.#smartStepping = false;
			const frame = await this.#topFrame(session);
			if (this.#paused.has(session.id)) this.#onDidPause.fire({ session, frame });
		}
	}

	/** One DAP step on the thread; resolves once the debugger stopped again (false if it didn't). */
	async #step(session: vscode.DebugSession, request: 'stepIn' | 'stepOut', threadId: number): Promise<boolean> {
		this.#paused.delete(session.id);
		const stopped = this.#nextStop(session.id);
		await session.customRequest(request, { threadId });
		return stopped;
	}

	#nextStop(sessionId: string, timeoutMs = 15_000): Promise<boolean> {
		return new Promise((resolve) => {
			const done = (value: boolean) => {
				clearTimeout(timer);
				this.#stopListeners.delete(listener);
				ended.dispose();
				resolve(value);
			};
			const listener = (id: string) => id === sessionId && done(true);
			const timer = setTimeout(() => done(false), timeoutMs);
			const ended = vscode.debug.onDidTerminateDebugSession((s) => s.id === sessionId && done(false));
			this.#stopListeners.add(listener);
		});
	}

	/** The frame focused in the Call Stack view, else the top frame; undefined unless paused. */
	async focusedFrame(): Promise<FrameData | undefined> {
		const session = vscode.debug.activeDebugSession;
		if (!session || !this.#paused.has(session.id)) return undefined;
		return this.#focusedFrameData(session, await this.callStack());
	}

	async #focusedFrameData(session: vscode.DebugSession, stack: readonly FrameData[]): Promise<FrameData | undefined> {
		const id = await this.#focusedFrame(session);
		return stack.find((f) => f.id === id) ?? stack[0];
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
