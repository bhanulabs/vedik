// AI in Vedik is the agent you already use: Claude Code or Codex, from Open VSX. Vedik has no chat
// of its own. It opens the agent, hands it questions (<leader> a), and gives it what only the
// editor knows, over MCP: the project index, diagnostics, what you're looking at, the debugger.
//
// How the agent reaches this window: the agent starts Vedik's bridge (dist/agent-bridge.js, run by
// Vedik's own executable as Node) from its settings, where Vedik adds it with your consent. The
// bridge finds this window through a file in ~/.vedik/run (port and token of the local server
// below) and forwards each tool call here.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	AGENTS,
	claudeConfigFile,
	codexConfigFile,
	createTools,
	instanceFile,
	removeFromClaudeConfig,
	removeFromCodexConfig,
	upsertClaudeConfig,
	upsertCodexConfig,
	validate,
	type AgentId,
	type AgentTool,
	type EditorPort,
	type McpServerEntry,
	type ToolOutput,
} from '@vedik/agent-tools';
import { CONFIG_DIR } from './config';

const SERVER_NAME = 'vedik';
const CONSENT_KEY = 'vedik.ai.connect';
const MAX_BODY = 1024 * 1024;
const IDS = Object.keys(AGENTS) as AgentId[];

type Consent = 'yes' | 'no' | undefined;

export interface AgentServiceOptions {
	/** Where windows announce themselves to the bridge. Default `~/.vedik/run`. */
	readonly runDir?: string;
	/** Process environment and home folder, for finding the agents' settings files. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly home?: string;
}

export class AgentService implements vscode.Disposable {
	readonly log: vscode.LogOutputChannel;
	readonly tools: readonly AgentTool[];
	/** Tests: answer a debugger-evaluation approval without the dialog. */
	approveHook: ((client: string, expression: string) => Promise<boolean | undefined>) | undefined;
	/** Tests: see each call as it finishes. */
	callHook: ((call: { client: string; tool: string; ok: boolean }) => void) | undefined;
	readonly #context: vscode.ExtensionContext;
	readonly #runDir: string;
	readonly #env: Readonly<Record<string, string | undefined>>;
	readonly #home: string;
	readonly #token = randomBytes(24).toString('hex');
	readonly #disposables: vscode.Disposable[] = [];
	#server: Server | undefined;
	#port = 0;
	#focusedAt = Date.now();
	#asked = false;

	constructor(context: vscode.ExtensionContext, port: EditorPort, options: AgentServiceOptions = {}) {
		this.#context = context;
		this.#runDir = options.runDir ?? path.join(CONFIG_DIR, 'run');
		this.#env = options.env ?? process.env;
		this.#home = options.home ?? homedir();
		this.tools = createTools(port);
		this.log = vscode.window.createOutputChannel('Vedik: Agent Tool Calls', { log: true });
		this.#disposables.push(this.log);
	}

	/** The command and arguments an agent runs to start the bridge. */
	get serverEntry(): McpServerEntry {
		return {
			command: process.execPath,
			args: [this.#context.asAbsolutePath(path.join('dist', 'agent-bridge.js'))],
			env: { ELECTRON_RUN_AS_NODE: '1', VEDIK_MCP_DIR: this.#runDir },
		};
	}

	get port(): number {
		return this.#port;
	}

	get consent(): Consent {
		return this.#context.globalState.get<Consent>(CONSENT_KEY);
	}

	/** Start the local tool server, announce this window, and keep the agents' settings current. */
	async start(): Promise<void> {
		this.#server = createServer((req, res) => void this.#serve(req, res));
		await new Promise<void>((resolve, reject) => {
			this.#server!.once('error', reject);
			this.#server!.listen(0, '127.0.0.1', () => resolve());
		});
		this.#port = (this.#server.address() as AddressInfo).port;
		this.#announce();
		this.#disposables.push(
			vscode.workspace.onDidChangeWorkspaceFolders(() => this.#announce()),
			vscode.window.onDidChangeWindowState((s) => {
				if (!s.focused) return;
				this.#focusedAt = Date.now();
				this.#announce();
			}),
			vscode.extensions.onDidChange(() => void this.#keepConnected()),
		);
		await this.#keepConnected();
	}

	// ─── The agents' settings ──────────────────────────────────────────────────

	/** Which agents to write settings for: the installed ones, and any whose settings file already exists. */
	#targets(all: boolean): AgentId[] {
		if (all) return IDS;
		return IDS.filter((id) => !!vscode.extensions.getExtension(AGENTS[id].extension) || this.#readSettings(id) !== undefined);
	}

	#settingsFile(id: AgentId): string {
		return id === 'claude-code' ? claudeConfigFile(this.#env, this.#home) : codexConfigFile(this.#env, this.#home);
	}

	#readSettings(id: AgentId): string | undefined {
		try {
			return readFileSync(this.#settingsFile(id), 'utf8');
		} catch {
			return undefined;
		}
	}

	/** Change an agent's settings file; false when it couldn't be read as what it should be. */
	#edit(id: AgentId, change: (text: string | undefined) => string | undefined): boolean {
		const file = this.#settingsFile(id);
		let next: string | undefined;
		try {
			next = change(this.#readSettings(id));
		} catch (e) {
			this.log.error(`${file} could not be read (${e instanceof Error ? e.message : String(e)}); left it unchanged.`);
			return false;
		}
		if (next === undefined) return true;
		mkdirSync(path.dirname(file), { recursive: true });
		const temp = `${file}.vedik-${process.pid}.tmp`;
		writeFileSync(temp, next, { mode: 0o600 });
		renameSync(temp, file);
		this.log.info(`Updated ${file}.`);
		return true;
	}

	#register(id: AgentId): boolean {
		const entry = this.serverEntry;
		return this.#edit(id, (text) => (id === 'claude-code' ? upsertClaudeConfig(text, SERVER_NAME, entry) : upsertCodexConfig(text, SERVER_NAME, entry)));
	}

	/** With consent, keep the entries current (Vedik moved, an agent was installed); without an answer yet, ask once per session. */
	async #keepConnected(): Promise<void> {
		const consent = this.consent;
		const targets = this.#targets(false);
		if (consent === 'yes') {
			for (const id of targets) this.#register(id);
			return;
		}
		if (consent === 'no' || this.#asked || targets.length === 0) return;
		this.#asked = true;
		const names = targets.map((id) => AGENTS[id].name).join(' and ');
		const choice = await vscode.window.showInformationMessage(
			`Give ${names} Vedik's project index? Vedik adds a "${SERVER_NAME}" MCP server to ${targets.map((id) => this.#displayPath(id)).join(' and ')}, so the agent can find usages, callers and what breaks from the index.`,
			'Connect',
			'Not Now',
			'Never',
		);
		if (choice === 'Connect') await this.connect();
		else if (choice === 'Never') await this.#context.globalState.update(CONSENT_KEY, 'no');
	}

	#displayPath(id: AgentId): string {
		const file = this.#settingsFile(id);
		return file.startsWith(this.#home) ? `~${file.slice(this.#home.length)}` : file;
	}

	/** AI: Connect Agents to the Project Index. */
	async connect(): Promise<AgentId[]> {
		await this.#context.globalState.update(CONSENT_KEY, 'yes');
		const targets = this.#targets(false);
		const done = (targets.length > 0 ? targets : IDS).filter((id) => this.#register(id));
		if (done.length > 0) {
			void vscode.window.showInformationMessage(`${done.map((id) => AGENTS[id].name).join(' and ')} can use Vedik's project index. Start a new conversation in the agent to load it.`);
		}
		return done;
	}

	/** AI: Disconnect Agents from the Project Index. */
	async disconnect(): Promise<void> {
		await this.#context.globalState.update(CONSENT_KEY, 'no');
		for (const id of IDS) this.#edit(id, (text) => (id === 'claude-code' ? removeFromClaudeConfig(text, SERVER_NAME) : removeFromCodexConfig(text, SERVER_NAME)));
		void vscode.window.showInformationMessage(`Removed the "${SERVER_NAME}" MCP server from Claude Code's and Codex's settings.`);
	}

	// ─── This window, for the bridge ───────────────────────────────────────────

	#announce(): void {
		if (!this.#port) return;
		try {
			mkdirSync(this.#runDir, { recursive: true });
			const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
			const file = instanceFile(this.#runDir, process.pid);
			const temp = `${file}.tmp`;
			writeFileSync(temp, JSON.stringify({ pid: process.pid, port: this.#port, token: this.#token, folders, focusedAt: this.#focusedAt, version: vscode.version }), { mode: 0o600 });
			renameSync(temp, file);
		} catch (e) {
			this.log.error(`Couldn't write to ${this.#runDir}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const reply = (status: number, body: unknown) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(body));
		};
		const given = Buffer.from(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
		const expected = Buffer.from(this.#token);
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401, { error: 'unauthorized' });
		if (req.method !== 'POST' || req.url !== '/call') return reply(404, { error: 'not found' });
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of req as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_BODY) return reply(413, { error: 'too large' });
			chunks.push(chunk);
		}
		let body: { name?: unknown; input?: unknown; client?: unknown };
		try {
			body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		} catch {
			return reply(400, { error: 'not JSON' });
		}
		const client = typeof body.client === 'string' ? body.client : 'an agent';
		reply(200, await this.call(String(body.name), (body.input ?? {}) as Record<string, unknown>, client));
	}

	/** Run a tool for an agent. Debugger evaluation asks first, every time. */
	async call(name: string, input: Record<string, unknown>, client: string): Promise<ToolOutput> {
		const tool = this.tools.find((t) => t.name === name);
		if (!tool) return { content: `Unknown tool: ${name}`, isError: true };
		const problem = validate(tool.input_schema, input);
		if (problem) return { content: `Invalid input: ${problem}`, isError: true };
		const label = tool.label(input);
		const started = Date.now();
		let out: ToolOutput;
		try {
			if (tool.risk === 'debug' && !(await this.#approve(client, String(input['expression'] ?? '')))) out = { content: 'The user declined this evaluation.', isError: true };
			else out = await tool.run(input);
		} catch (e) {
			out = { content: e instanceof Error ? e.message : String(e), isError: true };
		}
		const ok = typeof out === 'string' || !out.isError;
		this.log.info(`${client}: ${label} (${Date.now() - started} ms)${ok ? '' : ` failed: ${typeof out === 'string' ? '' : out.content.slice(0, 200)}`}`);
		this.callHook?.({ client, tool: name, ok });
		return out;
	}

	async #approve(client: string, expression: string): Promise<boolean> {
		const hooked = await this.approveHook?.(client, expression);
		if (hooked !== undefined) return hooked;
		const choice = await vscode.window.showWarningMessage(`${client} wants to evaluate an expression in the paused program.`, { modal: true, detail: `${expression}\n\nIt can run code with side effects.` }, 'Evaluate');
		return choice === 'Evaluate';
	}

	// ─── <leader> a ─────────────────────────────────────────────────────────────

	/** The agent to work with: the setting, the only one installed, or the user's pick. Offers to install one. */
	async agent(): Promise<AgentId | undefined> {
		const setting = vscode.workspace.getConfiguration('vedik.ai').get<string>('agent', 'auto');
		const installed = IDS.filter((id) => !!vscode.extensions.getExtension(AGENTS[id].extension));
		if (setting === 'claude-code' || setting === 'codex') return installed.includes(setting) ? setting : this.#install(setting);
		if (installed.length === 1) return installed[0];
		if (installed.length === 0) return this.#install(undefined);
		return this.chooseAgent();
	}

	/** AI: Choose Agent…, saved to `vedik.ai.agent`. */
	async chooseAgent(): Promise<AgentId | undefined> {
		const pick = await vscode.window.showQuickPick(
			IDS.map((id) => ({ label: AGENTS[id].name, description: vscode.extensions.getExtension(AGENTS[id].extension) ? 'installed' : 'not installed', id })),
			{ placeHolder: 'Which agent should <leader> a work with?' },
		);
		if (!pick) return undefined;
		await vscode.workspace.getConfiguration('vedik.ai').update('agent', pick.id, vscode.ConfigurationTarget.Global);
		return vscode.extensions.getExtension(AGENTS[pick.id].extension) ? pick.id : this.#install(pick.id);
	}

	async #install(wanted: AgentId | undefined): Promise<AgentId | undefined> {
		let id = wanted;
		if (!id) {
			const pick = await vscode.window.showInformationMessage("Vedik works with Claude Code or Codex for AI. Install one from Open VSX?", 'Claude Code', 'Codex');
			id = IDS.find((i) => AGENTS[i].name === pick);
		} else {
			const ok = await vscode.window.showInformationMessage(`${AGENTS[id].name} isn't installed. Install it from Open VSX?`, 'Install');
			if (ok !== 'Install') return undefined;
		}
		if (!id) return undefined;
		await vscode.commands.executeCommand('workbench.extensions.installExtension', AGENTS[id].extension);
		for (let i = 0; i < 40 && !vscode.extensions.getExtension(AGENTS[id].extension); i++) await new Promise((r) => setTimeout(r, 250));
		return vscode.extensions.getExtension(AGENTS[id].extension) ? id : undefined;
	}

	/** AI: Open Agent; with a prompt, a new conversation that starts with it (Codex: on the clipboard to paste). */
	async open(prompt?: string): Promise<AgentId | undefined> {
		const id = await this.agent();
		if (!id) return undefined;
		if (id === 'claude-code') {
			await vscode.commands.executeCommand(prompt ? 'claude-vscode.editor.open' : 'claude-vscode.editor.openLast', ...(prompt ? [undefined, prompt] : []));
		} else {
			await vscode.commands.executeCommand('chatgpt.openSidebar');
			if (prompt) {
				await vscode.env.clipboard.writeText(prompt);
				void vscode.window.showInformationMessage('The question is on the clipboard: paste it into Codex (Ctrl+V).');
			}
		}
		return id;
	}

	/** AI: New Conversation. */
	async newChat(): Promise<void> {
		const id = await this.agent();
		if (id) await vscode.commands.executeCommand(id === 'claude-code' ? 'claude-vscode.newConversation' : 'chatgpt.newChat');
	}

	/** AI: Add Selection to Agent. */
	async addSelection(): Promise<void> {
		const id = await this.agent();
		if (id) await vscode.commands.executeCommand(id === 'claude-code' ? 'claude-vscode.insertAtMention' : 'chatgpt.addToThread');
	}

	/** The question AI: What Breaks If I Change This? asks, for the declaration at the cursor. */
	async whatBreaksPrompt(): Promise<string | undefined> {
		const context = await this.tools.find((t) => t.name === 'editor_context')!.run({});
		const c = JSON.parse(typeof context === 'string' ? context : context.content) as { word?: string; enclosing?: string[]; file?: string; line?: number };
		const name = c.word ?? c.enclosing?.at(-1);
		if (!name) return undefined;
		const where = c.file ? ` (in ${c.file}, line ${c.line})` : '';
		const how = this.consent === 'yes' ? "Start with Vedik's analyze_impact tool, then read the code that matters." : 'Find its implementations, overrides, usages, the files that import it and related tests.';
		return `What breaks if I change \`${name}\`${where}? ${how} List what depends on it, grouped by file, then propose a refactor that keeps callers working.`;
	}

	/** AI: What Breaks If I Change This?: the impact question, handed to the agent. */
	async whatBreaks(): Promise<void> {
		const prompt = await this.whatBreaksPrompt();
		if (!prompt) {
			void vscode.window.showInformationMessage('Put the cursor on a class, function or method first.');
			return;
		}
		await this.open(prompt);
	}

	dispose(): void {
		this.#server?.close();
		rmSync(instanceFile(this.#runDir, process.pid), { force: true });
		for (const d of this.#disposables) d.dispose();
	}
}
