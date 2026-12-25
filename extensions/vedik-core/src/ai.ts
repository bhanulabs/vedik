// Claude in Vedik: the chat, credentials, settings, approvals (with diff previews) and the audit
// log. The agent loop, tools and context engine are in @vedik/ai-engine; the Anthropic SDK runs
// here, in the extension host process, never in the renderer.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import Anthropic from '@anthropic-ai/sdk';
import type { AiSettings } from '@vedik/config';
import {
	Agent,
	AuditLog,
	createTools,
	DEFAULT_APPROVALS,
	editorContextBlock,
	projectMap,
	systemPrompt,
	type AgentEvent,
	type ApprovalAnswer,
	type ApprovalRequest,
	type Effort,
	type EditorContext,
	type EditorPort,
	type ToolPreview,
} from '@vedik/ai-engine';
import { ChatView, type ViewAction, type ViewMessage } from './ai-view';

export const DEFAULT_MODEL = 'claude-opus-5-6';
const DEFAULT_EFFORT: Effort = 'medium';
const DEFAULT_MAX_TOKENS = 128_000;
const SECRET_KEY = 'vedik.ai.apiKey';
const DIFF_SCHEME = 'vedik-claude';
const PROJECT_INSTRUCTIONS = ['CLAUDE.md', 'AGENTS.md'];
const MAX_INSTRUCTIONS = 20_000;

interface Chat {
	readonly id: string;
	readonly agent: Agent;
	readonly model: string;
	readonly effort: Effort;
	/** What the view shows, replayed when it reloads. */
	readonly transcript: ViewMessage[];
	readonly usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
	controller?: AbortController | undefined;
}

interface Pending {
	readonly request: ApprovalRequest;
	readonly resolve: (answer: ApprovalAnswer) => void;
}

export class AiService implements vscode.Disposable {
	readonly view: ChatView;
	readonly audit: AuditLog;
	readonly #disposables: vscode.Disposable[] = [];
	readonly #pending = new Map<string, Pending>();
	/** Proposed file contents by approval id, served to the diff editor. */
	readonly #proposed = new Map<string, { before: string; after: string }>();
	#chat: Chat | undefined;
	#configured: AiSettings = {};
	#credentials: 'stored' | 'environment' | 'none' = 'none';
	/** Test hook: answers approvals instead of the view (undefined: ask in the view). */
	approveHook: ((request: ApprovalRequest) => Promise<ApprovalAnswer | undefined>) | undefined;
	/** Test hook: sees every agent event. */
	eventHook: ((event: AgentEvent) => void) | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly port: EditorPort,
		private readonly output: vscode.OutputChannel,
	) {
		this.view = new ChatView(context.extensionUri);
		this.audit = new AuditLog(path.join(context.globalStorageUri.fsPath, 'ai'));
		this.#disposables.push(
			vscode.window.registerWebviewViewProvider(ChatView.id, this.view, { webviewOptions: { retainContextWhenHidden: true } }),
			this.view.onAction((a) => void this.handleAction(a)),
			vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
				provideTextDocumentContent: (uri) => {
					const [, side, id] = uri.path.split('/');
					const p = this.#proposed.get(id ?? '');
					return side === 'after' ? (p?.after ?? '') : (p?.before ?? '');
				},
			}),
			context.secrets.onDidChange((e) => {
				if (e.key === SECRET_KEY) void this.#refreshCredentials();
			}),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('vedik.ai')) this.#postState();
			}),
		);
		void this.#refreshCredentials();
	}

	/** config.ts `ai`. Applies to chats started after it changes. */
	setConfigured(settings: AiSettings | undefined): void {
		this.#configured = settings ?? {};
		this.#postState();
	}

	get model(): string {
		return this.#configured.model ?? vscode.workspace.getConfiguration('vedik.ai').get<string>('model') ?? DEFAULT_MODEL;
	}

	get effort(): Effort {
		return this.#configured.effort ?? vscode.workspace.getConfiguration('vedik.ai').get<Effort>('effort') ?? DEFAULT_EFFORT;
	}

	get busy(): boolean {
		return !!this.#chat?.controller;
	}

	/** The current chat's conversation, as sent to the API (for tests and the API). */
	get messages(): readonly Anthropic.Beta.BetaMessageParam[] {
		return this.#chat?.agent.messages ?? [];
	}

	/** Send a message to Claude, as if typed in the chat. Resolves when Claude's turn ends. */
	async ask(text: string): Promise<string> {
		await this.view.reveal();
		const chat = this.#chat ?? (await this.#newChat());
		if (chat.controller) throw new Error('Claude is still answering');
		const context: EditorContext = await this.port.editorContext().catch(() => ({ openFiles: [], dirtyFiles: [] }));
		const where = context.file ? `${context.file}${context.line ? `:${context.line}` : ''}${context.selection ? ' (with the selection)' : ''}` : undefined;
		this.#show(chat, { t: 'user', text, ...(where ? { context: `Context: ${where}` } : {}) });
		const controller = new AbortController();
		chat.controller = controller;
		this.#postState();
		let outcome: string;
		try {
			outcome = await chat.agent.send(`${editorContextBlock(context)}\n\n${text}`, controller.signal);
		} catch (error) {
			this.#show(chat, { t: 'error', message: error instanceof Error ? error.message : String(error) });
			outcome = 'error';
		} finally {
			chat.controller = undefined;
			for (const [, p] of this.#pending) p.resolve({ decision: 'deny' });
			this.#pending.clear();
		}
		if (outcome === 'cancelled') this.#show(chat, { t: 'notice', message: 'Stopped.' });
		this.#show(chat, { t: 'done' });
		this.#postState();
		return outcome;
	}

	stop(): void {
		this.#chat?.controller?.abort();
	}

	async newChat(): Promise<void> {
		this.stop();
		this.#chat = undefined;
		this.view.post({ t: 'clear' });
		this.#postState();
	}

	/** Claude: What Breaks If I Change This?, for the declaration at the cursor. */
	async whatBreaks(): Promise<string | undefined> {
		const context = await this.port.editorContext();
		const name = context.word ?? context.enclosing?.at(-1);
		if (!name) {
			void vscode.window.showInformationMessage('Put the cursor on a class, function or method first.');
			return undefined;
		}
		if (this.busy) {
			void vscode.window.showInformationMessage('Claude is still answering; stop it or wait.');
			return undefined;
		}
		if (this.#chat && this.#chat.agent.messages.length > 0) await this.newChat();
		const where = context.file ? ` (at ${context.file}:${context.line})` : '';
		return this.ask(`What breaks if I change \`${name}\`${where}? Include implementations, usages, dependent modules and tests, then propose a refactor.`);
	}

	async setApiKey(): Promise<void> {
		const key = await vscode.window.showInputBox({
			title: 'Claude: Set API Key',
			prompt: 'Your Anthropic API key, from the Claude Console (platform.claude.com). Vedik keeps it in your operating system\'s keychain.',
			password: true,
			ignoreFocusOut: true,
			placeHolder: 'sk-ant-...',
		});
		if (!key?.trim()) return;
		await this.context.secrets.store(SECRET_KEY, key.trim());
		await this.#refreshCredentials();
		void vscode.window.showInformationMessage('Claude API key saved. New chats use it.');
	}

	async clearApiKey(): Promise<void> {
		await this.context.secrets.delete(SECRET_KEY);
		await this.#refreshCredentials();
		void vscode.window.showInformationMessage('Claude API key removed from the keychain.');
	}

	async showAudit(): Promise<void> {
		const file = this.audit.file();
		try {
			await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
		} catch {
			void vscode.window.showInformationMessage(`Nothing in today's audit log yet (${file}).`);
		}
	}

	// ─── chats

	async #newChat(): Promise<Chat> {
		const id = randomUUID();
		const model = this.model;
		const effort = this.effort;
		const map = await projectMap(this.port).catch((e: unknown) => `Couldn't map the project: ${String(e)}`);
		const instructions = await this.#instructions();
		const system = systemPrompt({ projectMap: map, platform: this.port.platform, date: new Date().toISOString().slice(0, 10), instructions });
		const baseURL = vscode.workspace.getConfiguration('vedik.ai').get<string>('baseUrl')?.trim() || undefined;
		const customEndpoint = !!(baseURL ?? process.env.ANTHROPIC_BASE_URL);
		const chat: Chat = {
			id,
			model,
			effort,
			transcript: [],
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			agent: new Agent({
				client: await this.#client(baseURL),
				model,
				effort,
				maxTokens: this.#configured.maxTokens ?? DEFAULT_MAX_TOKENS,
				system,
				tools: createTools(this.port),
				approvals: { ...DEFAULT_APPROVALS, ...this.#configured.approvals },
				approve: (r) => this.#approve(r),
				onEvent: (e) => this.#onEvent(chat, e),
				audit: (entry) => void this.audit.write({ ...entry, workspace: this.port.workspaceFolders().map((f) => f.path) }),
				chatId: id,
				// Gateways and proxies may reject the field (the real API accepts it).
				eagerInputStreaming: !customEndpoint,
			}),
		};
		this.#chat = chat;
		this.output.appendLine(`[chat ${id}] ${model}, effort ${effort}, ${system.length.toLocaleString('en-US')} characters of instructions`);
		return chat;
	}

	async #client(baseURL: string | undefined): Promise<Anthropic> {
		const stored = await this.context.secrets.get(SECRET_KEY);
		const options = { maxRetries: 2, ...(baseURL ? { baseURL } : {}) };
		// Without a stored key the SDK finds credentials itself: ANTHROPIC_API_KEY,
		// ANTHROPIC_AUTH_TOKEN, or a profile from `ant auth login`.
		try {
			return new Anthropic(stored ? { ...options, apiKey: stored } : options);
		} catch {
			return new Anthropic({ ...options, apiKey: 'missing' });
		}
	}

	async #instructions(): Promise<{ source: string; text: string }[]> {
		const out: { source: string; text: string }[] = [];
		if (this.#configured.instructions) out.push({ source: 'config.ts ai.instructions', text: this.#configured.instructions });
		for (const folder of this.port.workspaceFolders()) {
			for (const name of PROJECT_INSTRUCTIONS) {
				const text = await readFile(path.join(folder.path, name), 'utf8').catch(() => undefined);
				if (text === undefined) continue;
				out.push({ source: `${folder.name}/${name}`, text: text.length > MAX_INSTRUCTIONS ? `${text.slice(0, MAX_INSTRUCTIONS)}\n[cut]` : text });
				break;
			}
		}
		return out;
	}

	#onEvent(chat: Chat, e: AgentEvent): void {
		this.eventHook?.(e);
		switch (e.type) {
			case 'text':
				this.#show(chat, { t: 'text', delta: e.delta });
				break;
			case 'thinking':
				this.#show(chat, { t: 'thinking', text: e.text });
				break;
			case 'toolStart':
				this.#show(chat, { t: 'tool', id: e.id, label: e.label, risk: e.risk, status: 'running' });
				break;
			case 'toolEnd':
				this.#closeDiff(e.id);
				this.#show(chat, { t: 'tool', id: e.id, label: this.#labelOf(chat, e.id), risk: '', status: e.decision === 'denied' ? 'denied' : e.ok ? 'done' : 'error', summary: e.summary });
				break;
			case 'usage':
				chat.usage.input += e.usage.input;
				chat.usage.output += e.usage.output;
				chat.usage.cacheRead += e.usage.cacheRead;
				chat.usage.cacheWrite += e.usage.cacheWrite;
				this.#postState();
				break;
			case 'fallback':
				this.#show(chat, { t: 'notice', message: `${e.from} declined; ${e.to} answered instead.` });
				break;
			case 'notice':
				this.#show(chat, { t: 'notice', message: e.message });
				break;
			case 'error': {
				const message =
					e.kind === 'auth'
						? `The Anthropic API didn't accept the credentials (${e.message}).`
						: e.kind === 'rateLimit'
							? `Rate limited: ${e.message}. Wait a moment and send again.`
							: e.kind === 'overloaded'
								? `The API is overloaded or failing (${e.message}). Try again shortly.`
								: e.kind === 'connection'
									? `Couldn't reach the Anthropic API: ${e.message}`
									: e.message;
				this.#show(chat, { t: 'error', message, ...(e.kind === 'auth' ? { action: 'setKey' as const } : {}) });
				this.output.appendLine(`[chat ${chat.id}] ${e.kind}: ${e.message}`);
				break;
			}
			case 'request':
				break;
		}
	}

	#labelOf(chat: Chat, id: string): string {
		for (let i = chat.transcript.length - 1; i >= 0; i--) {
			const m = chat.transcript[i]!;
			if (m.t === 'tool' && m.id === id) return m.label;
		}
		return '';
	}

	/** Post to the view and keep it for replay (text deltas merged). */
	#show(chat: Chat, message: ViewMessage): void {
		const last = chat.transcript.at(-1);
		if (message.t === 'text' && last?.t === 'text') last.delta += message.delta;
		else if (message.t === 'tool') {
			const i = chat.transcript.findIndex((m) => m.t === 'tool' && m.id === message.id);
			if (i >= 0) chat.transcript[i] = message;
			else chat.transcript.push(message);
		} else chat.transcript.push({ ...message });
		if (chat === this.#chat) this.view.post(message);
	}

	#postState(): void {
		const chat = this.#chat;
		this.view.post({
			t: 'state',
			model: chat?.model ?? this.model,
			effort: chat?.effort ?? this.effort,
			credentials: this.#credentials,
			busy: this.busy,
			usage: chat?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
	}

	async #refreshCredentials(): Promise<void> {
		const stored = await this.context.secrets.get(SECRET_KEY);
		this.#credentials = stored ? 'stored' : process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ? 'environment' : 'none';
		this.#postState();
	}

	// ─── approvals

	async #approve(request: ApprovalRequest): Promise<ApprovalAnswer> {
		const hooked = await this.approveHook?.(request);
		if (hooked) return hooked;
		const chat = this.#chat;
		if (!chat) return { decision: 'deny' };
		const preview = request.preview;
		this.#show(chat, {
			t: 'tool',
			id: request.id,
			label: request.label,
			risk: request.risk,
			status: 'asking',
			...(preview ? { preview: previewForView(preview) } : {}),
			canAllowForChat: request.canAllowForChat,
		});
		const answer = new Promise<ApprovalAnswer>((resolve) => this.#pending.set(request.id, { request, resolve }));
		if (preview?.kind === 'diff') await this.#openDiff(request.id, preview);
		if (!this.view.visible) await this.view.reveal();
		return answer;
	}

	async #openDiff(id: string, preview: Extract<ToolPreview, { kind: 'diff' }>): Promise<void> {
		this.#proposed.set(id, { before: preview.before, after: preview.after });
		const name = path.basename(preview.path);
		const left = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/before/${id}/${name}` });
		const right = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/after/${id}/${name}` });
		await vscode.commands.executeCommand('vscode.diff', left, right, `Claude: ${preview.relativePath} (${preview.isNew ? 'new file' : 'proposed'})`, { preview: true, preserveFocus: true });
	}

	#closeDiff(id: string): void {
		if (!this.#proposed.delete(id)) return;
		const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === DIFF_SCHEME && t.input.modified.path.split('/')[2] === id);
		if (tabs.length > 0) void vscode.window.tabGroups.close(tabs, true);
	}

	// ─── the view

	/** A user action in the chat view (also used by tests to click approvals). */
	async handleAction(a: ViewAction): Promise<void> {
		switch (a.t) {
			case 'ready':
				this.view.post({ t: 'clear' });
				for (const m of this.#chat?.transcript ?? []) this.view.post(m);
				this.#postState();
				break;
			case 'send':
				if (this.busy) return;
				await this.ask(a.text);
				break;
			case 'stop':
				this.stop();
				break;
			case 'newChat':
				await this.newChat();
				break;
			case 'approve': {
				const p = this.#pending.get(a.id);
				if (!p) return;
				this.#pending.delete(a.id);
				p.resolve({ decision: a.decision, ...(a.message?.trim() ? { message: a.message.trim() } : {}) });
				break;
			}
			case 'showDiff': {
				const p = this.#pending.get(a.id)?.request.preview;
				if (p?.kind === 'diff') await this.#openDiff(a.id, p);
				break;
			}
			case 'open':
				await this.#open(a.target);
				break;
			case 'link':
				if (/^https?:\/\//.test(a.url)) await vscode.env.openExternal(vscode.Uri.parse(a.url));
				break;
			case 'setKey':
				await this.setApiKey();
				break;
			case 'audit':
				await this.showAudit();
				break;
		}
	}

	/** Open `path:line` from a link in Claude's answer. */
	async #open(target: string): Promise<void> {
		const m = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/.exec(target);
		const resolved = m && this.port.resolve(m[1]!);
		if (!resolved?.readable) return;
		let file = resolved.path;
		// A bare or partial path: let the index find it.
		if (!(await this.port.readText(file).catch(() => undefined)) && !path.isAbsolute(m![1]!)) {
			const hit = (await this.port.index.search(m![1]!, { files: true, symbols: false, limit: 5 })).files.find((f) => f.relativePath.endsWith(m![1]!.replace(/\\/g, '/')));
			if (!hit) return;
			file = hit.path;
		}
		const line = m![2] ? Math.max(0, Number(m![2]) - 1) : 0;
		const end = m![3] ? Math.max(line, Number(m![3]) - 1) : line;
		await vscode.window.showTextDocument(vscode.Uri.file(file), { selection: new vscode.Range(line, 0, end, 0), preview: true });
	}

	dispose(): void {
		this.stop();
		for (const d of this.#disposables) d.dispose();
	}
}

function previewForView(p: ToolPreview): Extract<ViewMessage, { t: 'tool' }>['preview'] {
	return p.kind === 'diff' ? { kind: 'diff', path: p.relativePath, isNew: p.isNew, added: p.added, removed: p.removed } : { kind: 'command', text: p.text, ...(p.cwd ? { cwd: p.cwd } : {}) };
}
