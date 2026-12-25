// The Claude chat view: a webview in the secondary side bar. It renders what AiService sends and
// posts the user's actions back; all state lives in the extension, so a reloaded view is replayed.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** Extension → view. */
export type ViewMessage =
	| { t: 'state'; model: string; effort: string; credentials: 'stored' | 'environment' | 'none'; busy: boolean; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } }
	| { t: 'user'; text: string; context?: string }
	| { t: 'text'; delta: string }
	| { t: 'thinking'; text: string }
	| { t: 'tool'; id: string; label: string; risk: string; status: 'running' | 'asking' | 'done' | 'error' | 'denied'; summary?: string; preview?: { kind: 'diff'; path: string; isNew: boolean; added: number; removed: number } | { kind: 'command'; text: string; cwd?: string } | undefined; canAllowForChat?: boolean }
	| { t: 'notice'; message: string }
	| { t: 'error'; message: string; action?: 'setKey' }
	| { t: 'done' }
	| { t: 'clear' }
	| { t: 'prefill'; text: string; send: boolean };

/** View → extension. */
export type ViewAction =
	| { t: 'ready' }
	| { t: 'send'; text: string }
	| { t: 'stop' }
	| { t: 'newChat' }
	| { t: 'approve'; id: string; decision: 'allow' | 'allowForChat' | 'deny'; message?: string }
	| { t: 'showDiff'; id: string }
	| { t: 'open'; target: string }
	| { t: 'link'; url: string }
	| { t: 'setKey' }
	| { t: 'audit' };

export class ChatView implements vscode.WebviewViewProvider {
	static readonly id = 'vedik.claude';
	#view: vscode.WebviewView | undefined;
	readonly #onAction = new vscode.EventEmitter<ViewAction>();
	readonly onAction = this.#onAction.event;

	constructor(private readonly extensionUri: vscode.Uri) {}

	get visible(): boolean {
		return this.#view?.visible ?? false;
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.#view = view;
		view.webview.options = { enableScripts: true, localResourceRoots: [] };
		view.webview.html = html(view.webview);
		view.webview.onDidReceiveMessage((m: ViewAction) => this.#onAction.fire(m));
		view.onDidDispose(() => {
			if (this.#view === view) this.#view = undefined;
		});
	}

	post(message: ViewMessage): void {
		void this.#view?.webview.postMessage(message);
	}

	/** Show the view (and focus its input). */
	async reveal(): Promise<void> {
		if (this.#view) this.#view.show(false);
		else await vscode.commands.executeCommand(`${ChatView.id}.focus`);
	}
}

function html(webview: vscode.Webview): string {
	const nonce = randomBytes(16).toString('base64');
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<header>
	<span id="model" title="Model and effort (ai.model / ai.effort in your config)"></span>
	<span class="spacer"></span>
	<button class="icon" id="audit" title="Audit log">Log</button>
	<button class="icon" id="new" title="New chat">New</button>
</header>
<main id="log"><div class="empty" id="empty">
	<p><b>Ask Claude about your project.</b></p>
	<p>Claude uses the project index (symbols, usages, the type hierarchy, imports) and sees what you're editing. You approve every edit (with a diff), command and debugger evaluation.</p>
	<p>Try: <a href="#" class="try">What breaks if I change the class at my cursor?</a></p>
</div></main>
<footer>
	<div id="usage"></div>
	<div class="composer">
		<textarea id="input" rows="3" placeholder="Ask Claude... (Enter to send, Shift+Enter for a new line)"></textarea>
		<button id="send">Send</button>
	</div>
</footer>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

const CSS = `
body { padding: 0; margin: 0; display: flex; flex-direction: column; height: 100vh; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
header { display: flex; align-items: center; gap: 4px; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); font-size: 11px; color: var(--vscode-descriptionForeground); }
.spacer { flex: 1; }
button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 3px 10px; cursor: pointer; border-radius: 2px; font-size: 12px; }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary, button.icon { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button.icon { padding: 1px 6px; font-size: 11px; }
main { flex: 1; overflow-y: auto; padding: 8px 10px; }
.empty { color: var(--vscode-descriptionForeground); line-height: 1.5; }
.msg { margin: 10px 0; line-height: 1.5; overflow-wrap: anywhere; }
.user { background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); padding: 6px 8px; border-radius: 4px; white-space: pre-wrap; }
.user .ctx { display: block; font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 4px; white-space: normal; }
.assistant p { margin: 6px 0; }
.assistant pre { background: var(--vscode-textCodeBlock-background); padding: 6px 8px; overflow-x: auto; border-radius: 3px; }
.assistant code { font-family: var(--vscode-editor-font-family); font-size: 0.95em; }
.assistant :not(pre) > code { background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
.assistant table { border-collapse: collapse; margin: 6px 0; font-size: 12px; }
.assistant th, .assistant td { border: 1px solid var(--vscode-panel-border); padding: 2px 6px; text-align: left; vertical-align: top; }
.assistant h1, .assistant h2, .assistant h3, .assistant h4 { font-size: 1.05em; margin: 10px 0 4px; }
.assistant ul, .assistant ol { padding-left: 20px; margin: 4px 0; }
a { color: var(--vscode-textLink-foreground); text-decoration: none; cursor: pointer; }
a:hover { text-decoration: underline; }
details.thinking { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 6px 0; }
details.thinking summary { cursor: pointer; }
details.thinking div { white-space: pre-wrap; padding: 4px 0 4px 12px; border-left: 2px solid var(--vscode-panel-border); }
.tool { font-size: 12px; margin: 4px 0; padding: 3px 6px; border-left: 2px solid var(--vscode-panel-border); color: var(--vscode-descriptionForeground); }
.tool .label { color: var(--vscode-foreground); }
.tool.asking { border-left-color: var(--vscode-editorWarning-foreground); background: var(--vscode-inputValidation-warningBackground, transparent); padding: 6px; }
.tool.error .status, .tool.denied .status { color: var(--vscode-errorForeground); }
.tool .summary { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tool pre { white-space: pre-wrap; margin: 4px 0; font-family: var(--vscode-editor-font-family); color: var(--vscode-foreground); }
.tool .actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.tool input { width: 100%; box-sizing: border-box; margin-top: 4px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 2px 4px; }
.notice { font-size: 12px; color: var(--vscode-descriptionForeground); font-style: italic; margin: 6px 0; }
.error { font-size: 12px; color: var(--vscode-errorForeground); margin: 6px 0; }
.working { font-size: 12px; color: var(--vscode-descriptionForeground); margin: 6px 0; }
.working::after { content: '...'; animation: dots 1.2s steps(4, end) infinite; display: inline-block; width: 1.2em; overflow: hidden; vertical-align: bottom; }
@keyframes dots { 0% { width: 0; } 100% { width: 1.2em; } }
footer { border-top: 1px solid var(--vscode-panel-border); padding: 6px 8px; }
#usage { font-size: 11px; color: var(--vscode-descriptionForeground); margin-bottom: 4px; min-height: 1em; }
.composer { display: flex; gap: 6px; align-items: flex-end; }
textarea { flex: 1; resize: vertical; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; font-family: inherit; font-size: inherit; }
textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
`;

const SCRIPT = String.raw`
const vscode = acquireVsCodeApi();
const log = document.getElementById('log');
const input = document.getElementById('input');
const sendButton = document.getElementById('send');
let busy = false;
let current = null; // the assistant message being streamed: { el, text }
let working = null;
const tools = new Map();

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FILE_REF = /(^|[\s(\x60])((?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z][\w]{0,9}(?::\d+(?:-\d+)?)?)(?=$|[\s),.;:\x60])/g;

function inline(text) {
	let out = esc(text);
	const codes = [];
	out = out.replace(/\x60([^\x60]+)\x60/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
	out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, t, u) => '<a data-url="' + u + '">' + t + '</a>');
	out = out.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\W)\*([^*\s][^*]*)\*(?=\W|$)/g, '$1<i>$2</i>');
	out = out.replace(FILE_REF, (m, pre, ref) => ref.includes('/') || /:\d/.test(ref) ? pre + '<a data-open="' + ref + '">' + ref + '</a>' : m);
	return out.replace(/\u0000(\d+)\u0000/g, (_, i) => {
		const c = codes[Number(i)];
		return /^(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z]\w{0,9}(?::\d+(?:-\d+)?)?$/.test(c) && (c.includes('/') || /:\d/.test(c)) ? '<a data-open="' + c + '"><code>' + c + '</code></a>' : '<code>' + c + '</code>';
	});
}

function markdown(src) {
	const lines = src.split('\n');
	const out = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const fence = /^\s*\x60\x60\x60/.test(line);
		if (fence) {
			const body = [];
			i++;
			while (i < lines.length && !/^\s*\x60\x60\x60/.test(lines[i])) body.push(lines[i++]);
			i++;
			out.push('<pre><code>' + esc(body.join('\n')) + '</code></pre>');
			continue;
		}
		const h = /^(#{1,6})\s+(.*)$/.exec(line);
		if (h) { out.push('<h' + Math.min(4, h[1].length) + '>' + inline(h[2]) + '</h' + Math.min(4, h[1].length) + '>'); i++; continue; }
		if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
			const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
			let t = '<table><tr>' + cells(line).map((c) => '<th>' + inline(c) + '</th>').join('') + '</tr>';
			i += 2;
			while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) t += '<tr>' + cells(lines[i++]).map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>';
			out.push(t + '</table>');
			continue;
		}
		const list = /^\s*([-*]|\d+[.)])\s+/.exec(line);
		if (list) {
			const ordered = /\d/.test(list[1]);
			let l = ordered ? '<ol>' : '<ul>';
			while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) {
				let item = lines[i].replace(/^\s*([-*]|\d+[.)])\s+/, '');
				i++;
				while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) item += ' ' + lines[i++].trim();
				l += '<li>' + inline(item) + '</li>';
			}
			out.push(l + (ordered ? '</ol>' : '</ul>'));
			continue;
		}
		if (line.trim() === '') { i++; continue; }
		const para = [line];
		i++;
		while (i < lines.length && lines[i].trim() !== '' && !/^\s*(\x60\x60\x60|#{1,6}\s|[-*]\s|\d+[.)]\s|\|)/.test(lines[i])) para.push(lines[i++]);
		out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
	}
	return out.join('');
}

function add(el) {
	document.getElementById('empty')?.remove();
	if (working && working.parentNode) log.insertBefore(el, working); else log.appendChild(el);
	log.scrollTop = log.scrollHeight;
	return el;
}
function div(cls, html) { const d = document.createElement('div'); d.className = cls; if (html !== undefined) d.innerHTML = html; return d; }

// Messages waiting for their next render. Each keeps its own text, so a message that is no
// longer current (the turn ended, a tool card came next) still gets its last chunk drawn.
const dirty = new Set();
function renderCurrent() {
	if (dirty.size === 0) requestAnimationFrame(flush);
	dirty.add(current);
}
function flush() {
	const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
	for (const m of dirty) m.el.innerHTML = markdown(m.text);
	dirty.clear();
	if (atBottom) log.scrollTop = log.scrollHeight;
}

function setBusy(b) {
	busy = b;
	sendButton.textContent = b ? 'Stop' : 'Send';
	if (b && !working) { working = div('working', 'Claude is working'); log.appendChild(working); log.scrollTop = log.scrollHeight; }
	if (!b && working) { working.remove(); working = null; }
}

function toolCard(m) {
	let card = tools.get(m.id);
	if (!card) { card = div('tool'); tools.set(m.id, card); add(card); current = null; }
	card.className = 'tool ' + m.status;
	const icon = { running: '...', asking: '?', done: 'ok', error: 'failed', denied: 'denied' }[m.status];
	let h = '<span class="label">' + esc(m.label) + '</span> <span class="status">' + icon + '</span>';
	if (m.summary && m.status !== 'asking') h += '<span class="summary" title="' + esc(m.summary) + '">' + esc(m.summary) + '</span>';
	if (m.status === 'asking') {
		const p = m.preview;
		if (p && p.kind === 'diff') h += '<div>' + (p.isNew ? 'New file' : 'Edit') + ' <a data-diff="' + m.id + '">' + esc(p.path) + '</a>: +' + p.added + ' -' + p.removed + ' lines (diff opened in the editor)</div>';
		if (p && p.kind === 'command') h += '<pre>' + esc(p.text) + '</pre>' + (p.cwd ? '<div>in ' + esc(p.cwd) + '</div>' : '');
		const edit = p && p.kind === 'diff';
		h += '<input placeholder="Optional: tell Claude what to do instead" class="reason">';
		h += '<div class="actions"><button data-decide="allow">' + (edit ? 'Apply' : 'Allow') + '</button>';
		if (m.canAllowForChat) h += '<button class="secondary" data-decide="allowForChat">' + (edit ? 'Apply all edits in this chat' : 'Allow for this chat') + '</button>';
		h += '<button class="secondary" data-decide="deny">' + (edit ? 'Reject' : 'Deny') + '</button></div>';
	}
	card.innerHTML = h;
	card.dataset.id = m.id;
	log.scrollTop = log.scrollHeight;
}

function usageText(u) {
	if (!u || (u.input + u.output + u.cacheRead + u.cacheWrite) === 0) return '';
	const k = (n) => n >= 10000 ? Math.round(n / 1000) + 'k' : n.toLocaleString('en-US');
	return 'This chat: ' + k(u.input + u.cacheRead + u.cacheWrite) + ' input tokens (' + k(u.cacheRead) + ' from cache), ' + k(u.output) + ' output';
}

window.addEventListener('message', (e) => {
	const m = e.data;
	switch (m.t) {
		case 'state':
			document.getElementById('model').textContent = m.model + ' / ' + m.effort + (m.credentials === 'none' ? ' / no API key' : '');
			document.getElementById('usage').textContent = usageText(m.usage);
			setBusy(m.busy);
			break;
		case 'clear':
			dirty.clear();
			log.innerHTML = '';
			tools.clear();
			current = null;
			working = null;
			if (busy) setBusy(true);
			break;
		case 'user': {
			current = null;
			const d = add(div('msg user'));
			d.textContent = m.text;
			if (m.context) { const c = document.createElement('span'); c.className = 'ctx'; c.textContent = m.context; d.appendChild(c); }
			break;
		}
		case 'text':
			if (!current) current = { el: add(div('msg assistant')), text: '' };
			current.text += m.delta;
			renderCurrent();
			break;
		case 'thinking': {
			current = null;
			const d = add(document.createElement('details'));
			d.className = 'thinking';
			d.innerHTML = '<summary>Thought</summary><div></div>';
			d.querySelector('div').textContent = m.text;
			break;
		}
		case 'tool': toolCard(m); break;
		case 'notice': current = null; add(div('notice')).textContent = m.message; break;
		case 'error': {
			current = null;
			const d = add(div('error'));
			d.textContent = m.message + ' ';
			if (m.action === 'setKey') { const b = document.createElement('button'); b.textContent = 'Set API key'; b.dataset.action = 'setKey'; d.appendChild(b); }
			break;
		}
		case 'done': current = null; break;
		case 'prefill':
			input.value = m.text;
			input.focus();
			if (m.send && m.text.trim()) send();
			break;
	}
});

function send() {
	if (busy) { vscode.postMessage({ t: 'stop' }); return; }
	const text = input.value.trim();
	if (!text) return;
	input.value = '';
	vscode.postMessage({ t: 'send', text });
}
sendButton.addEventListener('click', send);
input.addEventListener('keydown', (e) => {
	if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
document.getElementById('new').addEventListener('click', () => vscode.postMessage({ t: 'newChat' }));
document.getElementById('audit').addEventListener('click', () => vscode.postMessage({ t: 'audit' }));
document.addEventListener('click', (e) => {
	const a = e.target.closest('[data-open],[data-url],[data-diff],[data-decide],[data-action],.try');
	if (!a) return;
	e.preventDefault();
	if (a.classList.contains('try')) { input.value = a.textContent; send(); return; }
	if (a.dataset.open) vscode.postMessage({ t: 'open', target: a.dataset.open });
	else if (a.dataset.url) vscode.postMessage({ t: 'link', url: a.dataset.url });
	else if (a.dataset.diff) vscode.postMessage({ t: 'showDiff', id: a.dataset.diff });
	else if (a.dataset.action === 'setKey') vscode.postMessage({ t: 'setKey' });
	else if (a.dataset.decide) {
		const card = a.closest('.tool');
		const reason = card.querySelector('.reason');
		vscode.postMessage({ t: 'approve', id: card.dataset.id, decision: a.dataset.decide, message: reason ? reason.value : '' });
		card.querySelectorAll('button,input').forEach((b) => (b.disabled = true));
	}
});
vscode.postMessage({ t: 'ready' });
input.focus();
`;
