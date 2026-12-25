// "What breaks if I change this?": everything the index knows that depends on a declaration.
// Usages come from the identifier index (resolution is by name); implementations and overrides
// from the type hierarchy; dependent modules from the import graph; tests from all three.
import type { HierarchySymbol, SymbolHit } from '@vedik/code-intelligence';
import type { IndexPort } from './ports.js';

export interface ImpactTarget {
	readonly name: string;
	/** Narrow to the declaration in this file (absolute, or as the index returned it). */
	readonly path?: string;
	/** 1-based line of the declaration, when there are several in the file. */
	readonly line?: number;
}

export interface ImpactSite {
	readonly line: number;
	readonly kind: string;
	/** The declaration the use is in (`HomePage.build`). */
	readonly in?: string;
	readonly text: string;
}

export interface ImpactReport {
	readonly target: { readonly name: string; readonly kind?: string; readonly container?: string; readonly declaredAt: readonly string[] };
	/** Other declarations in the project share the name, so name-based usages may include theirs. */
	readonly otherDeclarations: readonly string[];
	readonly supertypes: readonly { readonly name: string; readonly relation: string; readonly at?: string }[];
	readonly implementations: readonly { readonly name: string; readonly relation: string; readonly at?: string; readonly depth: number }[];
	/** Members with the same name in subtypes or supertypes of the declaring type. */
	readonly overrides: readonly { readonly in: string; readonly at: string; readonly direction: 'subtype' | 'supertype' }[];
	readonly usages: {
		readonly total: number;
		readonly files: number;
		readonly byFile: readonly { readonly file: string; readonly test: boolean; readonly count: number; readonly sites: readonly ImpactSite[] }[];
		/** Files left out of byFile, with their counts. */
		readonly moreFiles: readonly { readonly file: string; readonly count: number }[];
	};
	readonly dependents: {
		/** Files that import a declaring file. */
		readonly importers: readonly string[];
		/** Files that import those, and so on (up to three levels). */
		readonly transitive: readonly string[];
	};
	readonly tests: readonly { readonly file: string; readonly why: 'uses it' | 'imports a dependent' | 'named after its file' }[];
	readonly notes: readonly string[];
}

const TYPE_KINDS = new Set(['class', 'interface', 'mixin', 'enum', 'extension', 'typeAlias']);
const MAX_FILES = 60;
const MAX_SITES = 8;
const MAX_LINKS = 100;
const TRANSITIVE_DEPTH = 3;

const at = (s: { relativePath: string; line: number }) => `${s.relativePath}:${s.line + 1}`;

/** The declarations a target names: the chosen ones, and others sharing the name. */
async function resolveTarget(index: IndexPort, target: ImpactTarget, notes: string[]): Promise<{ chosen: SymbolHit[]; others: SymbolHit[] }> {
	const hits = (await index.search(target.name, { symbols: true, files: false, limit: 200 })).symbols.filter((s) => s.name === target.name && !s.library);
	let chosen: SymbolHit[] = hits;
	if (target.path) {
		const want = norm(target.path);
		const inFile = hits.filter((h) => norm(h.path) === want || norm(h.relativePath) === want || want.endsWith(`/${norm(h.relativePath)}`));
		if (inFile.length > 0) chosen = inFile;
		else notes.push(`No declaration of ${target.name} in ${target.path}; using every declaration of that name.`);
	}
	if (target.line !== undefined && chosen.length > 1) {
		const line = target.line - 1;
		const nearest = [...chosen].sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0]!;
		chosen = [nearest];
	}
	return { chosen, others: hits.filter((h) => !chosen.includes(h)) };
}

/** Supertypes and (transitive) subtypes of a type declaration. */
export async function typeHierarchy(index: IndexPort, target: ImpactTarget) {
	const notes: string[] = [];
	const { chosen } = await resolveTarget(index, target, notes);
	const primary = chosen.find((c) => TYPE_KINDS.has(c.symbolKind));
	if (!primary) return { notes: [...notes, `No class, interface, mixin or enum named ${target.name} in the project.`] };
	const root = (await index.prepareHierarchy('type', primary.path, primary.line, primary.column, primary.name).catch(() => []))[0];
	const supertypes = root ? (await index.supertypes(root).catch(() => [])).map((l) => ({ name: l.name, relation: l.relation, ...(l.symbol ? { at: at(l.symbol) } : {}) })) : [];
	const subtypes = root ? await subtypeClosure(index, root, at) : [];
	return { declaredAt: at(primary), kind: primary.symbolKind, supertypes, subtypes, ...(notes.length > 0 ? { notes } : {}) };
}

export async function analyzeImpact(index: IndexPort, target: ImpactTarget): Promise<ImpactReport> {
	const notes: string[] = [];
	const { chosen, others } = await resolveTarget(index, target, notes);
	if (chosen.length === 0) notes.push(`The index has no declaration named ${target.name}: only its uses are listed.`);
	const primary = chosen[0];
	if (others.length > 0) notes.push(`${others.length} other declaration(s) share the name ${target.name}; usages are matched by name, so some may belong to them.`);

	// Type hierarchy: implementations of a type, overrides of a member.
	const supertypes: { name: string; relation: string; at?: string }[] = [];
	const implementations: { name: string; relation: string; at?: string; depth: number }[] = [];
	const overrides: { in: string; at: string; direction: 'subtype' | 'supertype' }[] = [];
	if (primary && TYPE_KINDS.has(primary.symbolKind)) {
		const root = (await index.prepareHierarchy('type', primary.path, primary.line, primary.column, primary.name).catch(() => []))[0];
		if (root) {
			for (const link of await index.supertypes(root).catch(() => [])) supertypes.push({ name: link.name, relation: link.relation, ...(link.symbol ? { at: at(link.symbol) } : {}) });
			implementations.push(...(await subtypeClosure(index, root, at)));
		}
	} else if (primary?.container) {
		const typeName = primary.container.split('.').pop()!;
		const owner = (await index.search(typeName, { symbols: true, files: false, limit: 50 })).symbols.find((s) => s.name === typeName && !s.library && TYPE_KINDS.has(s.symbolKind));
		const root = owner && (await index.prepareHierarchy('type', owner.path, owner.line, owner.column, owner.name).catch(() => []))[0];
		if (root) {
			const subs = new Set((await subtypeClosure(index, root, at)).map((s) => s.name));
			const supers = new Set((await index.supertypes(root).catch(() => [])).map((s) => s.name));
			for (const h of others) {
				const c = h.container?.split('.').pop();
				if (c && subs.has(c)) overrides.push({ in: h.container!, at: at(h), direction: 'subtype' });
				if (c && supers.has(c)) overrides.push({ in: h.container!, at: at(h), direction: 'supertype' });
			}
		}
	}

	// Usages, by file.
	const usageResult = await index.usages(target.name);
	if (!usageResult) notes.push('The project index is not running, so usages are missing.');
	const project = (usageResult?.usages ?? []).filter((u) => !u.library && u.kind !== 'declaration');
	const byFileMap = new Map<string, ImpactSite[]>();
	for (const u of project) {
		const list = byFileMap.get(u.relativePath) ?? [];
		const inside = u.enclosing?.name ? [u.container, u.enclosing.name].filter(Boolean).join('.') : u.container;
		list.push({ line: u.line + 1, kind: u.kind, ...(inside ? { in: dedupeQualified(inside) } : {}), text: u.lineText.trim().slice(0, 160) });
		byFileMap.set(u.relativePath, list);
	}
	const files = [...byFileMap.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
	const byFile = files.slice(0, MAX_FILES).map(([file, sites]) => ({ file, test: index.isTestFile(file), count: sites.length, sites: sites.slice(0, MAX_SITES) }));
	const moreFiles = files.slice(MAX_FILES).map(([file, sites]) => ({ file, count: sites.length }));

	// Dependent modules, from the import graph.
	const declaring = [...new Set(chosen.map((c) => c.path))];
	const importers = new Set<string>();
	for (const file of declaring) {
		for (const i of (await index.dependencies(file).catch(() => undefined))?.importedBy ?? []) importers.add(index.relative(i.path));
	}
	const transitive = new Set<string>();
	const graph = await index.graph().catch(() => undefined);
	if (graph) {
		const importedBy = new Map<string, string[]>();
		for (const [from, to] of graph.edges) {
			const list = importedBy.get(to) ?? [];
			list.push(from);
			importedBy.set(to, list);
		}
		const keyOf = new Map(graph.files.map((f) => [index.relative(f), f]));
		const declaringRel = new Set(declaring.map((d) => index.relative(d)));
		let frontier = [...importers];
		const seen = new Set([...declaringRel, ...importers]);
		for (let depth = 1; depth < TRANSITIVE_DEPTH + 1 && frontier.length > 0; depth++) {
			const next: string[] = [];
			for (const file of frontier) {
				for (const from of importedBy.get(keyOf.get(file) ?? file) ?? []) {
					const rel = index.relative(from);
					if (seen.has(rel)) continue;
					seen.add(rel);
					transitive.add(rel);
					next.push(rel);
				}
			}
			frontier = next;
		}
	}

	// Tests: ones that use it, ones that import a dependent, ones named after a declaring file.
	const tests = new Map<string, 'uses it' | 'imports a dependent' | 'named after its file'>();
	for (const [file] of files) if (index.isTestFile(file)) tests.set(file, 'uses it');
	for (const file of [...importers, ...transitive]) if (index.isTestFile(file) && !tests.has(file)) tests.set(file, 'imports a dependent');
	for (const file of declaring) {
		const names = new Set(index.testFileNames(file).map((n) => n.toLowerCase()));
		if (names.size === 0) continue;
		const stem = (file.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '');
		const found = await index.search(stem, { files: true, symbols: false, limit: 50 }).catch(() => undefined);
		for (const f of found?.files ?? []) {
			const base = (f.relativePath.split('/').pop() ?? '').toLowerCase();
			if (!f.library && names.has(base) && !tests.has(f.relativePath)) tests.set(f.relativePath, 'named after its file');
		}
	}
	if (tests.size === 0) notes.push('No tests found that use it, import code that does, or are named after its file.');

	return {
		target: {
			name: target.name,
			...(primary ? { kind: primary.symbolKind } : {}),
			...(primary?.container ? { container: primary.container } : {}),
			declaredAt: chosen.map(at),
		},
		otherDeclarations: others.slice(0, 20).map((o) => `${o.container ? `${o.container}.` : ''}${o.name} (${o.symbolKind}) at ${at(o)}`),
		supertypes,
		implementations,
		overrides,
		usages: { total: project.length, files: files.length, byFile, moreFiles },
		dependents: { importers: [...importers].sort(), transitive: [...transitive].sort() },
		tests: [...tests.entries()].map(([file, why]) => ({ file, why })),
		notes,
	};
}

async function subtypeClosure(index: IndexPort, root: HierarchySymbol, at: (s: { relativePath: string; line: number }) => string) {
	const out: { name: string; relation: string; at?: string; depth: number }[] = [];
	const seen = new Set([`${root.path}#${root.name}`]);
	let frontier: HierarchySymbol[] = [root];
	for (let depth = 1; depth <= 4 && frontier.length > 0 && out.length < MAX_LINKS; depth++) {
		const next: HierarchySymbol[] = [];
		for (const t of frontier) {
			for (const link of await index.subtypes(t).catch(() => [])) {
				const key = link.symbol ? `${link.symbol.path}#${link.symbol.name}` : link.name;
				if (seen.has(key)) continue;
				seen.add(key);
				out.push({ name: link.name, relation: link.relation, ...(link.symbol ? { at: at(link.symbol) } : {}), depth });
				if (link.symbol) next.push(link.symbol);
			}
		}
		frontier = next;
	}
	return out;
}

function norm(p: string): string {
	return p.replace(/\\/g, '/').toLowerCase();
}

/** `Repo.Repo.load` → `Repo.load` (container and enclosing name can overlap). */
function dedupeQualified(name: string): string {
	const parts = name.split('.');
	return parts.filter((p, i) => p !== parts[i - 1]).join('.');
}
