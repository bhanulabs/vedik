// The tools Claude gets: the editor, the project index, edits (with a diff to approve), commands
// and the shell (approved), and the debugger (evaluation always approved).
import { applyEdits, changedLines, type TextEdit } from './edits.js';
import { analyzeImpact, typeHierarchy } from './impact.js';
import type { EditorPort, ResolvedPath } from './ports.js';
import { defineTool, type AgentTool, type ToolPreview } from './types.js';

const MAX_READ_LINES = 2000;

export function createTools(port: EditorPort): AgentTool[] {
	const rel = (p: string) => port.index.relative(p);
	const json = (value: unknown) => JSON.stringify(value);

	function place(path: string, purpose: 'read' | 'write'): ResolvedPath {
		const resolved = port.resolve(path);
		if (!resolved) throw new Error(`Can't place the path "${path}": give it relative to a workspace folder.`);
		if (purpose === 'read' && !resolved.readable) throw new Error(`${path} is outside the workspace and the indexed libraries.`);
		if (purpose === 'write' && !resolved.inWorkspace) throw new Error(`${path} is outside the workspace: Vedik only lets Claude change files in the open folders.`);
		return resolved;
	}

	return [
		defineTool<Record<string, never>>({
			name: 'editor_context',
			description: "What the user is looking at: the active file, cursor line, selection, the declarations around the cursor, open and unsaved files. Each user message already includes this; call it again after you've waited on the user or to see changes.",
			input_schema: { type: 'object', properties: {}, additionalProperties: false },
			risk: 'read',
			label: () => 'Editor context',
			run: async () => json(await port.editorContext()),
		}),

		defineTool<{ path: string; start_line?: number; end_line?: number }>({
			name: 'read_file',
			description: `Read a file as the editor has it (unsaved changes included), with line numbers. Up to ${MAX_READ_LINES} lines at a time: pass start_line/end_line (1-based, inclusive) for longer files.`,
			input_schema: {
				type: 'object',
				properties: {
					path: { type: 'string', description: 'Relative to a workspace folder (or absolute).' },
					start_line: { type: 'integer', minimum: 1 },
					end_line: { type: 'integer', minimum: 1 },
				},
				required: ['path'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Read ${i.path}${i.start_line ? `:${i.start_line}${i.end_line ? `-${i.end_line}` : ''}` : ''}`,
			run: async (i) => {
				const file = place(i.path, 'read');
				const text = await port.readText(file.path);
				if (text === undefined) return { content: `${file.relativePath} does not exist.`, isError: true };
				const lines = text.split(/\r?\n/);
				const from = Math.max(1, i.start_line ?? 1);
				const to = Math.min(lines.length, i.end_line ?? from + MAX_READ_LINES - 1, from + MAX_READ_LINES - 1);
				const body = lines.slice(from - 1, to).map((l, k) => `${String(from + k).padStart(5)}  ${l}`).join('\n');
				const more = to < lines.length ? `\n[Lines ${from}-${to} of ${lines.length}. Pass start_line=${to + 1} for more.]` : '';
				return `${file.relativePath} (${lines.length} lines)\n${body}${more}`;
			},
		}),

		defineTool<{ query?: string; glob?: string; limit?: number }>({
			name: 'find_files',
			description: 'Find project files: by fuzzy name with query (the Go to File ranking, e.g. "repo dart"), or by glob (e.g. "lib/**/*_test.dart"). Give one of the two.',
			input_schema: {
				type: 'object',
				properties: { query: { type: 'string' }, glob: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 } },
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Find files ${i.query ?? i.glob ?? ''}`,
			run: async (i) => {
				const limit = i.limit ?? 50;
				if (i.glob) return json((await port.findFiles(i.glob, limit)).map(rel));
				if (!i.query) return { content: 'Give query or glob.', isError: true };
				const found = await port.index.search(i.query, { files: true, symbols: false, limit });
				return json(found.files.map((f) => (f.library ? `${f.relativePath} (library ${f.library})` : f.relativePath)));
			},
		}),

		defineTool<{ pattern: string; regex?: boolean; case_sensitive?: boolean; glob?: string; limit?: number }>({
			name: 'search_text',
			description: 'Search file contents for text or a regular expression. For identifiers, find_usages is more complete and knows declarations from uses.',
			input_schema: {
				type: 'object',
				properties: {
					pattern: { type: 'string' },
					regex: { type: 'boolean', description: 'Treat pattern as a regular expression (default false).' },
					case_sensitive: { type: 'boolean' },
					glob: { type: 'string', description: 'Only files matching this glob, e.g. "lib/**/*.dart".' },
					limit: { type: 'integer', minimum: 1, maximum: 500 },
				},
				required: ['pattern'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Search "${i.pattern}"${i.glob ? ` in ${i.glob}` : ''}`,
			run: async (i) => {
				const hits = await port.searchText(i.pattern, { regex: i.regex === true, caseSensitive: i.case_sensitive === true, ...(i.glob ? { glob: i.glob } : {}), limit: i.limit ?? 100 });
				return hits.length === 0 ? 'No matches.' : hits.map((h) => `${h.relativePath}:${h.line}: ${h.text}`).join('\n');
			},
		}),

		defineTool<{ query: string; kind?: string; exact?: boolean; limit?: number }>({
			name: 'find_symbols',
			description: 'Find declarations (classes, functions, methods, fields, providers...) in the project and its indexed libraries, by fuzzy name or exactly.',
			input_schema: {
				type: 'object',
				properties: {
					query: { type: 'string' },
					kind: { type: 'string', description: 'Only this kind: class, interface, enum, mixin, extension, function, method, constructor, getter, setter, field, variable, constant, provider.' },
					exact: { type: 'boolean', description: 'Only symbols named exactly query.' },
					limit: { type: 'integer', minimum: 1, maximum: 200 },
				},
				required: ['query'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Find symbols "${i.query}"`,
			run: async (i) => {
				const found = await port.index.search(i.query, { symbols: true, files: false, limit: Math.max(i.limit ?? 30, 100) });
				const list = found.symbols
					.filter((s) => (!i.kind || s.symbolKind === i.kind) && (!i.exact || s.name === i.query))
					.slice(0, i.limit ?? 30)
					.map((s) => `${s.container ? `${s.container}.` : ''}${s.name} (${s.symbolKind}) ${s.relativePath}:${s.line + 1}${s.library ? ` [library ${s.library}]` : ''}${s.generatedFrom ? ` [generated from ${s.generatedFrom}]` : ''}`);
				return list.length === 0 ? 'No symbols found.' : list.join('\n');
			},
		}),

		defineTool<{ name: string; include_libraries?: boolean }>({
			name: 'find_usages',
			description: 'Every occurrence of an identifier in the project, with its kind (declaration, call, read, write, type, import...) and the declaration it is in. Matched by name. Unsaved editors are included.',
			input_schema: {
				type: 'object',
				properties: { name: { type: 'string', description: 'The identifier, e.g. load or UserRepository.' }, include_libraries: { type: 'boolean' } },
				required: ['name'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Find usages of ${i.name}`,
			run: async (i) => {
				const result = await port.index.usages(i.name);
				if (!result) return { content: 'The project index is not running.', isError: true };
				const list = result.usages.filter((u) => i.include_libraries || !u.library);
				if (list.length === 0) return `No occurrences of ${i.name}.`;
				const shown = list.slice(0, 300).map((u) => `${u.relativePath}:${u.line + 1} ${u.kind}${u.container ? ` in ${u.container}` : ''}: ${u.lineText.trim().slice(0, 160)}`);
				return `${list.length} occurrence(s) in ${new Set(list.map((u) => u.relativePath)).size} file(s)\n${shown.join('\n')}${list.length > 300 ? `\n[${list.length - 300} more]` : ''}`;
			},
		}),

		defineTool<{ name: string; path?: string }>({
			name: 'type_hierarchy',
			description: 'Supertypes and subtypes (transitively, up to 4 levels) of a class, interface, mixin or enum, with how each relates (extends, implements, with, on).',
			input_schema: {
				type: 'object',
				properties: { name: { type: 'string' }, path: { type: 'string', description: 'The file it is declared in, when several types share the name.' } },
				required: ['name'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Type hierarchy of ${i.name}`,
			run: async (i) => {
				return json(await typeHierarchy(port.index, { name: i.name, ...(i.path ? { path: i.path } : {}) }));
			},
		}),

		defineTool<{ name: string; path?: string }>({
			name: 'call_hierarchy',
			description: 'Who calls a function or method: each caller with its call sites. Resolution is by name; "alternatives" counts other declarations a call could also be.',
			input_schema: {
				type: 'object',
				properties: { name: { type: 'string' }, path: { type: 'string', description: 'The file it is declared in, when several share the name.' } },
				required: ['name'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Callers of ${i.name}`,
			run: async (i) => {
				const found = (await port.index.search(i.name, { symbols: true, files: false, limit: 100 })).symbols.filter((s) => s.name === i.name && !s.library);
				const want = i.path?.replace(/\\/g, '/').toLowerCase();
				const decl = (want && found.find((s) => s.relativePath.toLowerCase() === want || s.path.replace(/\\/g, '/').toLowerCase() === want)) || found[0];
				if (!decl) return { content: `No declaration named ${i.name} in the project.`, isError: true };
				const root = (await port.index.prepareHierarchy('call', decl.path, decl.line, decl.column, decl.name))[0];
				if (!root) return { content: `${i.name} at ${decl.relativePath}:${decl.line + 1} isn't a function or method.`, isError: true };
				const groups = await port.index.incomingCalls(root);
				return json({
					declaredAt: `${decl.relativePath}:${decl.line + 1}`,
					callers: groups.slice(0, 100).map((g) => ({
						caller: `${g.symbol.container ? `${g.symbol.container}.` : ''}${g.symbol.name}`,
						at: `${g.symbol.relativePath}:${g.symbol.line + 1}`,
						sites: g.sites.slice(0, 5).map((s) => `${g.symbol.relativePath}:${s.line + 1}: ${s.lineText.trim().slice(0, 140)}`),
						...(g.alternatives > 0 ? { alternatives: g.alternatives } : {}),
					})),
				});
			},
		}),

		defineTool<{ path: string }>({
			name: 'dependencies',
			description: "A file's imports (resolved to project files where possible) and the files that import it.",
			input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
			risk: 'read',
			label: (i) => `Dependencies of ${i.path}`,
			run: async (i) => {
				const file = place(i.path, 'read');
				const deps = await port.index.dependencies(file.path);
				if (!deps) return { content: 'The project index is not running.', isError: true };
				return json({
					imports: deps.imports.map((d) => ({ specifier: d.specifier, kind: d.kind, line: d.line + 1, ...(d.resolved ? { file: rel(d.resolved) } : {}) })),
					importedBy: deps.importedBy.map((d) => `${rel(d.path)}:${d.line + 1}`),
				});
			},
		}),

		defineTool<{ name: string; path?: string; line?: number }>({
			name: 'analyze_impact',
			description: 'What depends on a declaration, from the index: its declarations, supertypes, implementations (subtypes), overriding members, usages grouped by file with the declaration each is in, files that import its file (directly and up to three levels), and related tests. Use this first for "what breaks if I change X".',
			input_schema: {
				type: 'object',
				properties: {
					name: { type: 'string', description: 'The declaration, e.g. UserRepository or load.' },
					path: { type: 'string', description: 'Its file, when several declarations share the name.' },
					line: { type: 'integer', minimum: 1, description: 'Its line, when the file declares the name more than once.' },
				},
				required: ['name'],
				additionalProperties: false,
			},
			risk: 'read',
			label: (i) => `Analyze impact of ${i.name}`,
			run: async (i) => json(await analyzeImpact(port.index, { name: i.name, ...(i.path ? { path: i.path } : {}), ...(i.line ? { line: i.line } : {}) })),
		}),

		defineTool<{ path?: string }>({
			name: 'get_diagnostics',
			description: 'Errors and warnings from the language servers and linters: for one file, or the whole workspace.',
			input_schema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
			risk: 'read',
			label: (i) => `Diagnostics${i.path ? ` of ${i.path}` : ''}`,
			run: async (i) => {
				const list = port.diagnostics(i.path ? place(i.path, 'read').path : undefined);
				if (list.length === 0) return 'No problems reported.';
				return list.slice(0, 300).map((d) => `${d.relativePath}:${d.line} ${d.severity}${d.source ? ` [${d.source}]` : ''}: ${d.message}`).join('\n');
			},
		}),

		defineTool<{ path: string; edits: TextEdit[] }>({
			name: 'edit_file',
			description: 'Change a file by replacing text. Each old_text must appear exactly once in the file (include enough surrounding lines), and edits apply in order. The user sees the diff and approves it; the change is saved and can be undone.',
			input_schema: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					edits: {
						type: 'array',
						minItems: 1,
						items: {
							type: 'object',
							properties: { old_text: { type: 'string' }, new_text: { type: 'string' } },
							required: ['old_text', 'new_text'],
							additionalProperties: false,
						},
					},
				},
				required: ['path', 'edits'],
				additionalProperties: false,
			},
			risk: 'edit',
			label: (i) => `Edit ${i.path}`,
			prepare: async (i) => {
				const file = place(i.path, 'write');
				const before = await port.readText(file.path);
				if (before === undefined) throw new Error(`${file.relativePath} does not exist; use create_file.`);
				const after = applyEdits(before, i.edits);
				if (after === before) throw new Error('The edits change nothing.');
				return { kind: 'diff', path: file.path, relativePath: file.relativePath, before, after, isNew: false, ...changedLines(before, after) };
			},
			run: async (_i, ctx) => writePreview(port, ctx.preview),
		}),

		defineTool<{ path: string; content: string }>({
			name: 'create_file',
			description: "Create a new file with the given content (folders are created as needed). Fails if the file exists: use edit_file for that. The user sees the content and approves it.",
			input_schema: {
				type: 'object',
				properties: { path: { type: 'string' }, content: { type: 'string' } },
				required: ['path', 'content'],
				additionalProperties: false,
			},
			risk: 'edit',
			label: (i) => `Create ${i.path}`,
			prepare: async (i) => {
				const file = place(i.path, 'write');
				if ((await port.readText(file.path)) !== undefined) throw new Error(`${file.relativePath} already exists; use edit_file.`);
				return { kind: 'diff', path: file.path, relativePath: file.relativePath, before: '', after: i.content, isNew: true, ...changedLines('', i.content) };
			},
			run: async (_i, ctx) => writePreview(port, ctx.preview),
		}),

		defineTool<{ query: string }>({
			name: 'list_commands',
			description: "Find editor commands (Vedik's, the editor's, extensions') by words in their id or title, to run with run_command.",
			input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
			risk: 'read',
			label: (i) => `Commands matching "${i.query}"`,
			run: async (i) => {
				const list = await port.commands(i.query);
				return list.length === 0 ? 'No commands match.' : list.slice(0, 100).map((c) => (c.title ? `${c.id}: ${c.title}` : c.id)).join('\n');
			},
		}),

		defineTool<{ command: string; args?: unknown[] }>({
			name: 'run_command',
			description: 'Run an editor command by id (from list_commands), the way a key binding would. The user approves it first.',
			input_schema: {
				type: 'object',
				properties: {
					command: { type: 'string' },
					args: { type: 'array', items: { type: 'string' }, description: 'Arguments, when the command takes any.' },
				},
				required: ['command'],
				additionalProperties: false,
			},
			risk: 'run',
			label: (i) => `Run command ${i.command}`,
			prepare: async (i) => ({ kind: 'command', text: `${i.command}${i.args && i.args.length > 0 ? ` ${JSON.stringify(i.args)}` : ''}` }),
			run: async (i) => {
				const result = await port.executeCommand(i.command, i.args ?? []);
				return result === undefined ? 'Done.' : safeJson(result);
			},
		}),

		defineTool<{ command: string; cwd?: string; timeout_seconds?: number }>({
			name: 'run_shell',
			description: `Run a shell command in a workspace folder and get its output and exit code: tests, builds, git, linters. The user approves the exact command first. It can't read input; output past 60,000 characters is cut.`,
			input_schema: {
				type: 'object',
				properties: {
					command: { type: 'string' },
					cwd: { type: 'string', description: 'A folder in the workspace (default: the first workspace folder).' },
					timeout_seconds: { type: 'integer', minimum: 1, maximum: 1800, description: 'Default 300.' },
				},
				required: ['command'],
				additionalProperties: false,
			},
			risk: 'run',
			label: (i) => `Shell: ${i.command}`,
			prepare: async (i) => ({ kind: 'command', text: i.command, cwd: shellCwd(port, i.cwd) }),
			run: async (i, ctx) => {
				const result = await port.runShell(i.command, { cwd: shellCwd(port, i.cwd), timeoutMs: (i.timeout_seconds ?? 300) * 1000, signal: ctx.signal });
				const status = result.timedOut ? 'timed out (stopped)' : `exit code ${result.exitCode ?? 'none'}`;
				return { content: `${status}\n${result.output}`, isError: result.timedOut || (result.exitCode ?? 1) !== 0 };
			},
		}),

		defineTool<{ frame_id?: number }>({
			name: 'debug_state',
			description: "The active debug session: whether it's paused, the call stack, and the variables of a frame (default: the focused frame).",
			input_schema: { type: 'object', properties: { frame_id: { type: 'integer' } }, additionalProperties: false },
			risk: 'read',
			label: () => 'Debugger state',
			run: async (i) => {
				const state = await port.debugState(i.frame_id);
				return state ? json(state) : 'No debug session is running.';
			},
		}),

		defineTool<{ expression: string; frame_id?: number }>({
			name: 'debug_evaluate',
			description: 'Evaluate an expression in the paused program (default: the focused frame). It can run code with side effects, so the user approves every evaluation.',
			input_schema: {
				type: 'object',
				properties: { expression: { type: 'string' }, frame_id: { type: 'integer' } },
				required: ['expression'],
				additionalProperties: false,
			},
			risk: 'debug',
			alwaysAsk: true,
			label: (i) => `Evaluate ${i.expression}`,
			prepare: async (i) => ({ kind: 'command', text: i.expression }),
			run: async (i) => port.debugEvaluate(i.expression, i.frame_id),
		}),
	];
}

async function writePreview(port: EditorPort, preview: ToolPreview | undefined): Promise<string> {
	if (!preview || preview.kind !== 'diff') throw new Error('Nothing to write.');
	await port.writeText(preview.path, preview.after, preview.isNew ? undefined : preview.before);
	return preview.isNew ? `Created ${preview.relativePath} (${preview.added} lines).` : `Edited ${preview.relativePath}: +${preview.added} -${preview.removed} lines.`;
}

function shellCwd(port: EditorPort, cwd: string | undefined): string {
	const folders = port.workspaceFolders();
	if (!cwd) {
		if (!folders[0]) throw new Error('No folder is open to run commands in.');
		return folders[0].path;
	}
	const resolved = port.resolve(cwd);
	if (!resolved?.inWorkspace) throw new Error(`${cwd} is not a folder in the workspace.`);
	return resolved.path;
}

function safeJson(value: unknown): string {
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}
