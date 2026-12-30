// The tools Vedik gives AI agents (Claude Code, Codex) over MCP: what only the editor knows. The
// project index (symbols, usages, hierarchies, dependencies, impact), diagnostics, what the user is
// looking at, and the paused debugger. Agents read, edit and run things with their own tools.
import { analyzeImpact, typeHierarchy } from './impact.js';
import type { EditorPort, ResolvedPath } from './ports.js';
import { defineTool, type AgentTool } from './types.js';

export function createTools(port: EditorPort): AgentTool[] {
	const rel = (p: string) => port.index.relative(p);
	const json = (value: unknown) => JSON.stringify(value);

	function place(path: string): ResolvedPath {
		const resolved = port.resolve(path);
		if (!resolved) throw new Error(`Can't place the path "${path}": give it relative to a workspace folder.`);
		if (!resolved.readable) throw new Error(`${path} is outside the workspace and the indexed libraries.`);
		return resolved;
	}

	return [
		defineTool<Record<string, never>>({
			name: 'editor_context',
			description: 'What the user is looking at in Vedik: the active file, cursor line, selection, the declarations around the cursor (e.g. Repo, load), open and unsaved files.',
			input_schema: { type: 'object', properties: {}, additionalProperties: false },
			risk: 'read',
			label: () => 'Editor context',
			run: async () => json(await port.editorContext()),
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
				const file = place(i.path);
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
				const list = port.diagnostics(i.path ? place(i.path).path : undefined);
				if (list.length === 0) return 'No problems reported.';
				return list.slice(0, 300).map((d) => `${d.relativePath}:${d.line} ${d.severity}${d.source ? ` [${d.source}]` : ''}: ${d.message}`).join('\n');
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
			description: 'Evaluate an expression in the paused program (default: the focused frame). It can run code with side effects, so Vedik asks the user to approve every evaluation.',
			input_schema: {
				type: 'object',
				properties: { expression: { type: 'string' }, frame_id: { type: 'integer' } },
				required: ['expression'],
				additionalProperties: false,
			},
			risk: 'debug',
			label: (i) => `Evaluate ${i.expression}`,
			run: async (i) => port.debugEvaluate(i.expression, i.frame_id),
		}),
	];
}
