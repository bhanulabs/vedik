import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { folderEdges, folderOf, importCycles, layered, neighbourhood, type Edge, type LaidOutGraph } from '@vedik/code-intelligence';
import type { IndexService } from './index-service.js';

/**
 * The dependency graph viewer: a file's imports and importers in columns (click to walk the
 * graph, double-click to open), or the project as folders. Import cycles are drawn in red.
 */

type Mode = 'file' | 'folders';

interface ViewState {
	mode: Mode;
	/** The centre file (index path) in file mode. */
	center: string | undefined;
	depthIn: number;
	depthOut: number;
	folderDepth: number;
	follow: boolean;
}

interface Graph {
	readonly roots: readonly string[];
	readonly files: readonly string[];
	readonly edges: readonly Edge[];
	readonly cycles: readonly string[][];
}

type Message =
	| { type: 'ready' }
	| { type: 'focus'; id: string }
	| { type: 'open'; id: string }
	| { type: 'folder'; id: string }
	| { type: 'set'; state: Partial<ViewState> }
	| { type: 'refresh' }
	| { type: 'cycles' };

const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

export class DependencyGraphView implements vscode.Disposable {
	#panel: vscode.WebviewPanel | undefined;
	#graph: Graph | undefined;
	/** Lowercased (on Windows) path → the index's spelling of it. */
	#paths = new Map<string, string>();
	#state: ViewState = { mode: 'file', center: undefined, depthIn: 1, depthOut: 1, folderDepth: 2, follow: true };
	readonly #disposables: vscode.Disposable[] = [];
	/** The last graph sent to the page (for tests). */
	lastRendered: unknown;

	constructor(
		private readonly index: IndexService,
		private readonly output: vscode.LogOutputChannel,
	) {}

	dispose(): void {
		this.#panel?.dispose();
		this.#disposables.forEach((d) => d.dispose());
	}

	/** Vedik: Show Dependency Graph: around `uri` (default: the active file), or of folders when there's no file. */
	async show(uri?: vscode.Uri, mode?: Mode): Promise<void> {
		const file = uri ?? vscode.window.activeTextEditor?.document.uri;
		if (!(await this.#load(false))) return;
		const center = file?.scheme === 'file' ? this.#paths.get(key(file.fsPath)) : undefined;
		this.#state = { ...this.#state, mode: mode ?? (center ? 'file' : 'folders'), center: center ?? this.#state.center };
		if (this.#state.mode === 'file' && !this.#state.center) this.#state.mode = 'folders';
		if (this.#panel) {
			this.#panel.reveal(undefined, true);
			this.#render();
			return;
		}
		const panel = vscode.window.createWebviewPanel('vedik.dependencyGraph', 'Dependencies', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
			enableScripts: true,
			retainContextWhenHidden: true,
		});
		this.#panel = panel;
		panel.iconPath = new vscode.ThemeIcon('type-hierarchy');
		panel.webview.html = page(panel.webview);
		const subscriptions = [
			panel.webview.onDidReceiveMessage((m: Message) => void this.#handle(m)),
			vscode.window.onDidChangeActiveTextEditor((editor) => {
				if (!editor || !this.#state.follow || this.#state.mode !== 'file' || editor.document.uri.scheme !== 'file') return;
				const p = this.#paths.get(key(editor.document.uri.fsPath));
				if (p && p !== this.#state.center) {
					this.#state.center = p;
					this.#render();
				}
			}),
		];
		panel.onDidDispose(() => {
			subscriptions.forEach((d) => d.dispose());
			this.#panel = undefined;
		});
	}

	/** Fetch the graph from the index (again with `force`). False when there's no index. */
	async #load(force: boolean): Promise<boolean> {
		if (this.#graph && !force) return true;
		const data = await this.index.call('dependencyGraph').catch((e: Error) => {
			this.output.warn(`[graph] ${e.message}`);
			return undefined;
		});
		if (!data) {
			void vscode.window.showInformationMessage('Dependency graph: the project index isn\'t running. Open a folder, and check Vedik: Index Status.');
			return false;
		}
		this.#graph = { ...data, cycles: importCycles(data.edges) };
		this.#paths = new Map(data.files.map((f) => [key(f), f]));
		return true;
	}

	async #handle(message: Message): Promise<void> {
		switch (message.type) {
			case 'ready':
				this.#render();
				return;
			case 'focus':
				this.#state = { ...this.#state, mode: 'file', center: message.id };
				this.#render();
				return;
			case 'open':
				if (this.#state.mode === 'file') await vscode.window.showTextDocument(vscode.Uri.file(message.id), { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
				return;
			case 'folder':
				await this.#pickInFolder(message.id);
				return;
			case 'set':
				this.#state = { ...this.#state, ...message.state };
				this.#render();
				return;
			case 'refresh':
				await this.#load(true);
				this.#render();
				return;
			case 'cycles':
				await this.#pickCycle();
				return;
		}
	}

	#relative(file: string): string {
		const root = this.#graph?.roots.find((r) => key(file).startsWith(key(r) + path.sep));
		return (root ? path.relative(root, file) : file).replace(/\\/g, '/');
	}

	#render(): void {
		const graph = this.#graph;
		const panel = this.#panel;
		if (!graph || !panel) return;
		const s = this.#state;
		let laid: LaidOutGraph;
		let title: string;
		if (s.mode === 'file' && s.center) {
			laid = neighbourhood(graph.edges, s.center, s.depthOut, s.depthIn);
			title = this.#relative(s.center);
			panel.title = `Dependencies: ${path.basename(s.center)}`;
		} else {
			const root = graph.roots[0] ?? '';
			const allFolders = [...new Set(graph.files.map((f) => folderOf(f, root, s.folderDepth)))];
			laid = layered(folderEdges(graph.edges, root, s.folderDepth), allFolders);
			title = `${path.basename(root)}: folders`;
			panel.title = 'Dependencies: folders';
		}
		const nodes = laid.nodes.map((n) => ({
			...n,
			label: s.mode === 'file' ? path.basename(n.id) : n.id,
			title: s.mode === 'file' ? this.#relative(n.id) : `${n.id}: ${graph.files.filter((f) => folderOf(f, graph.roots[0] ?? '', s.folderDepth) === n.id).length} files`,
			center: s.mode === 'file' && n.id === s.center,
		}));
		void panel.webview.postMessage((this.lastRendered = {
			type: 'graph',
			state: s,
			title,
			nodes,
			edges: laid.edges,
			truncated: laid.truncated,
			stats: { files: graph.files.length, imports: graph.edges.length, cycles: graph.cycles.length },
		}));
	}

	async #pickInFolder(folder: string): Promise<void> {
		const graph = this.#graph;
		if (!graph) return;
		const root = graph.roots[0] ?? '';
		const files = graph.files.filter((f) => folderOf(f, root, this.#state.folderDepth) === folder);
		const chosen = await vscode.window.showQuickPick(
			files.map((f) => ({ label: path.basename(f), description: this.#relative(f), file: f })),
			{ title: `Dependencies: a file in ${folder}`, matchOnDescription: true },
		);
		if (chosen) {
			this.#state = { ...this.#state, mode: 'file', center: chosen.file };
			this.#render();
		}
	}

	async #pickCycle(): Promise<void> {
		const cycles = this.#graph?.cycles ?? [];
		if (cycles.length === 0) {
			void vscode.window.showInformationMessage('No import cycles in the project.');
			return;
		}
		const chosen = await vscode.window.showQuickPick(
			cycles.map((c) => ({
				label: `${c.length} files: ${c.map((f) => path.basename(f)).slice(0, 4).join(', ')}${c.length > 4 ? '…' : ''}`,
				description: this.#relative(c[0]!),
				cycle: c,
			})),
			{ title: `Import cycles (${cycles.length})`, placeHolder: 'Show a cycle in the graph' },
		);
		if (chosen) {
			const n = chosen.cycle.length;
			this.#state = { ...this.#state, mode: 'file', center: chosen.cycle[0]!, depthOut: Math.min(3, Math.max(this.#state.depthOut, n - 1)), depthIn: Math.max(this.#state.depthIn, 1) };
			this.#render();
		}
	}
}

function page(webview: vscode.Webview): string {
	const nonce = randomBytes(16).toString('base64');
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<header>
	<div class="seg" id="mode"><button data-mode="file">File</button><button data-mode="folders">Folders</button></div>
	<label class="file-only">Importers <select id="depthIn"><option>0</option><option>1</option><option>2</option><option>3</option></select></label>
	<label class="file-only">Imports <select id="depthOut"><option>1</option><option>2</option><option>3</option></select></label>
	<label class="folders-only">Depth <select id="folderDepth"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
	<label class="file-only"><input type="checkbox" id="follow"> Follow editor</label>
	<button id="cycles" class="link"></button>
	<span class="grow"></span>
	<span id="stats"></span>
	<button id="refresh" title="Reload from the index">Refresh</button>
</header>
<div id="title"></div>
<svg id="graph"><defs>
	<marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="arrow"/></marker>
	<marker id="arrow-cycle" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="arrow cycle"/></marker>
</defs><g id="viewport"></g></svg>
<div id="hint"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

const CSS = `
body { margin: 0; padding: 0; height: 100vh; display: flex; flex-direction: column; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); overflow: hidden; }
header { display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border); flex-wrap: wrap; }
.grow { flex: 1; }
button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 10px; border-radius: 2px; cursor: pointer; font: inherit; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0; }
button.link.bad { color: var(--vscode-errorForeground); }
.seg button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); font: inherit; }
body.mode-file .folders-only, body.mode-folders .file-only { display: none; }
#stats { opacity: .7; }
#title { padding: 6px 12px 0; opacity: .8; font-family: var(--vscode-editor-font-family); }
#graph { flex: 1; width: 100%; cursor: grab; }
#graph.panning { cursor: grabbing; }
.node rect { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-editorWidget-border, var(--vscode-panel-border)); stroke-width: 1; rx: 4; }
.node text { fill: var(--vscode-foreground); font-family: var(--vscode-editor-font-family); font-size: 12px; dominant-baseline: middle; pointer-events: none; }
.node { cursor: pointer; }
.node:hover rect { stroke: var(--vscode-focusBorder); }
.node.center rect { stroke: var(--vscode-focusBorder); stroke-width: 2; fill: var(--vscode-list-activeSelectionBackground); }
.node.center text { fill: var(--vscode-list-activeSelectionForeground); font-weight: 600; }
.node.cycle rect { stroke: var(--vscode-errorForeground); }
.edge { fill: none; stroke: var(--vscode-foreground); stroke-opacity: .35; stroke-width: 1.2; }
.edge.cycle { stroke: var(--vscode-errorForeground); stroke-opacity: .9; stroke-dasharray: 5 3; }
.edge.hot { stroke-opacity: .95; stroke-width: 2; }
.arrow { fill: var(--vscode-foreground); fill-opacity: .6; }
.arrow.cycle { fill: var(--vscode-errorForeground); fill-opacity: 1; }
.dim { opacity: .25; }
#hint { position: absolute; bottom: 8px; left: 12px; opacity: .55; font-size: 11px; }
.empty { fill: var(--vscode-descriptionForeground); font-size: 13px; }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const svg = document.getElementById('graph');
const viewport = document.getElementById('viewport');
const NS = 'http://www.w3.org/2000/svg';
const COL = 250, ROW = 34, W = 190, H = 24;
let state, view = { x: 0, y: 0, k: 1 }, current;

const el = (name, attrs, parent) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); parent && parent.appendChild(e); return e; };
const set = (patch) => vscode.postMessage({ type: 'set', state: patch });
const fit = (s, n) => s.length <= n ? s : s.slice(0, n - 1) + '…';

for (const b of document.querySelectorAll('#mode button')) b.onclick = () => set({ mode: b.dataset.mode });
for (const id of ['depthIn', 'depthOut', 'folderDepth']) document.getElementById(id).onchange = (e) => set({ [id]: Number(e.target.value) });
document.getElementById('follow').onchange = (e) => set({ follow: e.target.checked });
document.getElementById('refresh').onclick = () => vscode.postMessage({ type: 'refresh' });
document.getElementById('cycles').onclick = () => vscode.postMessage({ type: 'cycles' });

function applyView() { viewport.setAttribute('transform', 'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')'); }

function draw(g) {
	current = g; state = g.state;
	document.body.className = 'mode-' + state.mode;
	for (const b of document.querySelectorAll('#mode button')) b.classList.toggle('on', b.dataset.mode === state.mode);
	document.getElementById('depthIn').value = state.depthIn;
	document.getElementById('depthOut').value = state.depthOut;
	document.getElementById('folderDepth').value = state.folderDepth;
	document.getElementById('follow').checked = state.follow;
	const cycles = document.getElementById('cycles');
	cycles.textContent = g.stats.cycles === 0 ? 'No import cycles' : g.stats.cycles + ' import cycle' + (g.stats.cycles === 1 ? '' : 's');
	cycles.classList.toggle('bad', g.stats.cycles > 0);
	document.getElementById('stats').textContent = g.stats.files + ' files · ' + g.stats.imports + ' imports';
	document.getElementById('title').textContent = g.title + (g.truncated ? '  (' + g.truncated + ' more not shown)' : '');
	document.getElementById('hint').textContent = state.mode === 'file' ? 'Click: centre on a file · Double-click: open it · Drag: pan · Wheel: zoom' : 'Click a folder to pick one of its files · Drag: pan · Wheel: zoom';
	viewport.replaceChildren();
	if (g.nodes.length === 0) { el('text', { x: 20, y: 40, class: 'empty' }, viewport).textContent = 'No imports found.'; return; }
	const pos = new Map(g.nodes.map((n) => [n.id, { x: n.layer * COL, y: n.row * ROW }]));
	const edgeEls = [];
	for (const e of g.edges) {
		const a = pos.get(e.from), b = pos.get(e.to);
		let d;
		const span = Math.round(Math.abs(b.x - a.x) / COL);
		if (b.x > a.x && span > 1) {
			// Skips columns: arc below the boxes in between instead of through them.
			const x1 = a.x + W / 2, x2 = b.x - W / 2, low = Math.max(a.y, b.y) + ROW * (0.9 + 0.35 * span);
			d = 'M' + x1 + ',' + a.y + ' C' + (x1 + COL / 2) + ',' + low + ' ' + (x2 - COL / 2) + ',' + low + ' ' + x2 + ',' + b.y;
		}
		else if (b.x > a.x) { const x1 = a.x + W / 2, x2 = b.x - W / 2, mx = (x1 + x2) / 2; d = 'M' + x1 + ',' + a.y + ' C' + mx + ',' + a.y + ' ' + mx + ',' + b.y + ' ' + x2 + ',' + b.y; }
		else if (b.x < a.x) { const x1 = a.x - W / 2, x2 = b.x + W / 2, mx = (x1 + x2) / 2; d = 'M' + x1 + ',' + a.y + ' C' + mx + ',' + (a.y + 40) + ' ' + mx + ',' + (b.y + 40) + ' ' + x2 + ',' + b.y; }
		else { const x = a.x + W / 2, bend = x + 30 + Math.abs(b.y - a.y) / 3; d = 'M' + x + ',' + a.y + ' C' + bend + ',' + a.y + ' ' + bend + ',' + b.y + ' ' + x + ',' + b.y; }
		const p = el('path', { d, class: 'edge' + (e.cycle ? ' cycle' : ''), 'marker-end': e.cycle ? 'url(#arrow-cycle)' : 'url(#arrow)' }, viewport);
		p.dataset.from = e.from; p.dataset.to = e.to;
		edgeEls.push(p);
	}
	for (const n of g.nodes) {
		const p = pos.get(n.id);
		const node = el('g', { class: 'node' + (n.center ? ' center' : '') + (n.inCycle ? ' cycle' : ''), transform: 'translate(' + (p.x - W / 2) + ',' + (p.y - H / 2) + ')' }, viewport);
		el('rect', { width: W, height: H }, node);
		el('text', { x: 10, y: H / 2 }, node).textContent = fit(n.label, 26);
		el('title', {}, node).textContent = n.title + (n.inCycle ? '\\n(in an import cycle)' : '');
		node.onmouseenter = () => edgeEls.forEach((e) => { const hot = e.dataset.from === n.id || e.dataset.to === n.id; e.classList.toggle('hot', hot); e.classList.toggle('dim', !hot); });
		node.onmouseleave = () => edgeEls.forEach((e) => e.classList.remove('hot', 'dim'));
		let clickTimer;
		node.onclick = (ev) => {
			ev.stopPropagation();
			clearTimeout(clickTimer);
			clickTimer = setTimeout(() => vscode.postMessage({ type: state.mode === 'file' ? 'focus' : 'folder', id: n.id }), 220);
		};
		node.ondblclick = (ev) => { ev.stopPropagation(); clearTimeout(clickTimer); vscode.postMessage({ type: 'open', id: n.id }); };
	}
	fitView();
}

/** Scale and centre the drawing in the panel (again whenever the panel's size changes). */
function fitView() {
	const box = viewport.getBBox(), r = svg.getBoundingClientRect();
	if (r.width === 0 || r.height === 0 || box.width === 0) return;
	view.k = Math.min(1.2, Math.max(0.3, Math.min((r.width - 40) / box.width, (r.height - 40) / box.height)));
	view.x = r.width / 2 - (box.x + box.width / 2) * view.k;
	view.y = r.height / 2 - (box.y + box.height / 2) * view.k;
	applyView();
}

let drag;
svg.onmousedown = (e) => { drag = { x: e.clientX - view.x, y: e.clientY - view.y }; svg.classList.add('panning'); };
window.onmousemove = (e) => { if (drag) { view.x = e.clientX - drag.x; view.y = e.clientY - drag.y; applyView(); } };
window.onmouseup = () => { drag = undefined; svg.classList.remove('panning'); };
svg.onwheel = (e) => {
	e.preventDefault();
	const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
	const k = Math.min(3, Math.max(0.15, view.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
	view.x = mx - (mx - view.x) * (k / view.k); view.y = my - (my - view.y) * (k / view.k); view.k = k;
	applyView();
};
window.addEventListener('message', (e) => { if (e.data.type === 'graph') draw(e.data); });
new ResizeObserver(() => fitView()).observe(svg);
vscode.postMessage({ type: 'ready' });
`;
