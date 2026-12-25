// The context engine: a project map from the index, the system prompt, and the editor state sent
// with each message. The system prompt is built once per chat so the prompt cache keeps working;
// what changes from message to message (the cursor, the selection) goes in the user message.
import type { EditorContext, EditorPort } from './ports.js';

const PROJECT_FILES = ['pubspec.yaml', 'package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'analysis_options.yaml', 'tsconfig.json'];

/** A short overview of the project for the system prompt: folders, size, structure, hubs. */
export async function projectMap(port: EditorPort): Promise<string> {
	const lines: string[] = [];
	const folders = port.workspaceFolders();
	lines.push(folders.length > 0 ? `Workspace folders: ${folders.map((f) => `${f.name} (${f.path})`).join(', ')}` : 'No folder is open.');
	const status = await port.index.status().catch(() => undefined);
	if (status) {
		const libs = status.libraries.length > 0 ? `, plus ${status.libraryFiles.toLocaleString('en-US')} files of ${status.libraries.length} libraries (${status.libraries.slice(0, 25).join(', ')}${status.libraries.length > 25 ? ', ...' : ''})` : '';
		lines.push(`Project index: ${status.files.toLocaleString('en-US')} files, ${status.symbols.toLocaleString('en-US')} symbols${libs}${status.state === 'idle' ? '' : ` (still ${status.state})`}.`);
	} else {
		lines.push('The project index is not running: index tools will return nothing, so use search_text and read_file.');
	}
	const manifests = await port.findFiles(`**/{${PROJECT_FILES.join(',')}}`, 30).catch(() => []);
	if (manifests.length > 0) lines.push(`Project files: ${manifests.map((m) => port.index.relative(m)).sort().join(', ')}`);

	const graph = await port.index.graph().catch(() => undefined);
	if (graph && graph.files.length > 0) {
		const folderCounts = new Map<string, number>();
		for (const file of graph.files) {
			const rel = port.index.relative(file);
			const parts = rel.split('/');
			const folder = parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0]! : '.';
			folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
		}
		const top = [...folderCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 25);
		lines.push(`Source folders (files): ${top.map(([f, n]) => `${f} (${n})`).join(', ')}`);
		const inDegree = new Map<string, number>();
		for (const [, to] of graph.edges) inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
		const hubs = [...inDegree.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
		if (hubs.length > 0) lines.push(`Most imported files: ${hubs.map(([f, n]) => `${port.index.relative(f)} (${n})`).join(', ')}`);
		const cycles = port.index.importCycles(graph.edges);
		if (cycles.length > 0) lines.push(`Import cycles: ${cycles.length} (e.g. ${cycles[0]!.map((f) => port.index.relative(f)).join(' -> ')})`);
	}
	return lines.join('\n');
}

export interface SystemPromptOptions {
	readonly projectMap: string;
	readonly platform: string;
	readonly date: string;
	/** From config.ts `ai.instructions` and the project's CLAUDE.md / AGENTS.md. */
	readonly instructions?: readonly { readonly source: string; readonly text: string }[];
}

export function systemPrompt(o: SystemPromptOptions): string {
	const parts = [
		`You are Claude, working inside Vedik, a code editor, with the user on their project. Today is ${o.date}; the machine runs ${o.platform}.`,
		`You work through Vedik's tools, the same structured APIs the user and their config use. The project index has every declaration, every use of every identifier, the type hierarchy and the import graph: prefer find_symbols, find_usages, type_hierarchy, call_hierarchy, dependencies and analyze_impact over searching text, and use search_text for strings, comments and files the index doesn't cover. Usages are matched by identifier name, not resolved by type: when names are shared, say so instead of presenting matches as certain.`,
		`For "what breaks if I change X" questions, start with analyze_impact, then read the code that matters (implementations, callers that depend on the exact signature, tests) before answering. Ground every claim in what the tools returned, and name what you couldn't check.`,
		`Edits: edit_file and create_file show the user a diff to approve. Make focused edits, read a file before editing it, and don't rewrite whole files to change a few lines. Commands, shell commands and debugger evaluation also need the user's approval; if they deny a call, don't try to get the same effect another way. Ask them instead.`,
		`When you mention code, give its location as a relative path with a line (lib/data/repo.dart:42): Vedik makes those clickable. Answer in Markdown and keep it as short as the question allows.`,
		`<project>\n${o.projectMap}\n</project>`,
	];
	for (const i of o.instructions ?? []) {
		if (i.text.trim()) parts.push(`<instructions source="${i.source}">\n${i.text.trim()}\n</instructions>`);
	}
	return parts.join('\n\n');
}

/** The editor state sent with a user message, so Claude knows what "this" refers to. */
export function editorContextBlock(c: EditorContext): string {
	const lines: string[] = [];
	if (c.file) {
		const where = [c.file, c.line !== undefined ? `line ${c.line}` : '', c.language ? `(${c.language})` : ''].filter(Boolean).join(' ');
		lines.push(`Active file: ${where}`);
		if (c.enclosing && c.enclosing.length > 0) lines.push(`Cursor is in: ${c.enclosing.join(' > ')}`);
		if (c.word) lines.push(`Word at the cursor: ${c.word}`);
		if (c.selection) lines.push(`Selected text:\n\`\`\`\n${c.selection}\n\`\`\``);
	} else {
		lines.push('No file is open.');
	}
	if (c.openFiles.length > 0) lines.push(`Open files: ${c.openFiles.join(', ')}`);
	if (c.dirtyFiles.length > 0) lines.push(`Unsaved: ${c.dirtyFiles.join(', ')}`);
	return `<editor_context>\n${lines.join('\n')}\n</editor_context>`;
}
