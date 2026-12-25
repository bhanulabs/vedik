/**
 * The file dependency graph: import cycles, a file's neighbourhood, a folder overview, and a
 * layered layout for drawing them. Pure functions over `[from, to]` edges ("from imports to").
 */

export type Edge = readonly [from: string, to: string];

/** A node of a graph to draw: placed in a column (layer) and a row. */
export interface GraphNode {
	readonly id: string;
	/** Column: for a neighbourhood, negative for importers, 0 for the centre, positive for imports. */
	readonly layer: number;
	readonly row: number;
	/** In an import cycle (with another node of the graph). */
	readonly inCycle: boolean;
}

export interface GraphEdge {
	readonly from: string;
	readonly to: string;
	/** Part of an import cycle. */
	readonly cycle: boolean;
}

export interface LaidOutGraph {
	readonly nodes: readonly GraphNode[];
	readonly edges: readonly GraphEdge[];
	/** Nodes left out to keep it readable (a layer had more than the limit). */
	readonly truncated: number;
}

function adjacency(edges: readonly Edge[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const [from, to] of edges) {
		if (!out.has(from)) out.set(from, []);
		if (!out.has(to)) out.set(to, []);
		out.get(from)!.push(to);
	}
	return out;
}

/**
 * Import cycles: the strongly connected components with more than one node, or a node importing
 * itself (Tarjan's algorithm, iterative). Each is sorted; the list is sorted by size, then name.
 */
export function importCycles(edges: readonly Edge[]): string[][] {
	const next = adjacency(edges);
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const cycles: string[][] = [];
	let counter = 0;
	for (const root of next.keys()) {
		if (index.has(root)) continue;
		// Explicit DFS stack of [node, position in its successors].
		const work: [string, number][] = [[root, 0]];
		index.set(root, counter);
		low.set(root, counter++);
		stack.push(root);
		onStack.add(root);
		while (work.length > 0) {
			const frame = work[work.length - 1]!;
			const [node, i] = frame;
			const successors = next.get(node)!;
			if (i < successors.length) {
				frame[1]++;
				const succ = successors[i]!;
				if (!index.has(succ)) {
					index.set(succ, counter);
					low.set(succ, counter++);
					stack.push(succ);
					onStack.add(succ);
					work.push([succ, 0]);
				} else if (onStack.has(succ)) {
					low.set(node, Math.min(low.get(node)!, index.get(succ)!));
				}
				continue;
			}
			work.pop();
			const parent = work[work.length - 1];
			if (parent) low.set(parent[0], Math.min(low.get(parent[0])!, low.get(node)!));
			if (low.get(node) === index.get(node)) {
				const component: string[] = [];
				let member: string;
				do {
					member = stack.pop()!;
					onStack.delete(member);
					component.push(member);
				} while (member !== node);
				if (component.length > 1 || successors.includes(node)) cycles.push(component.sort());
			}
		}
	}
	return cycles.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
}

/** Edges whose two ends are in the same cycle. */
function cycleEdges(edges: readonly Edge[], cycles: readonly string[][]): Set<string> {
	const componentOf = new Map<string, number>();
	cycles.forEach((c, i) => c.forEach((n) => componentOf.set(n, i)));
	const out = new Set<string>();
	for (const [from, to] of edges) {
		const c = componentOf.get(from);
		if (c !== undefined && c === componentOf.get(to)) out.add(`${from}\n${to}`);
	}
	return out;
}

/**
 * A file's neighbourhood, laid out in columns: what imports it (up to `depthIn` steps) to the
 * left, the file in the middle, what it imports (up to `depthOut` steps) to the right. A file
 * reachable both ways sits on the side it's nearer to (imports when tied). At most `limit`
 * files per column; rows are ordered to keep edges short.
 */
export function neighbourhood(edges: readonly Edge[], center: string, depthOut = 1, depthIn = 1, limit = 40): LaidOutGraph {
	const out = adjacency(edges);
	const into = adjacency(edges.map(([a, b]) => [b, a] as const));
	const layerOf = new Map<string, number>([[center, 0]]);
	const walk = (next: Map<string, string[]>, depth: number, sign: 1 | -1) => {
		let frontier = [center];
		for (let d = 1; d <= depth && frontier.length > 0; d++) {
			const found: string[] = [];
			for (const node of frontier) {
				for (const n of next.get(node) ?? []) {
					const known = layerOf.get(n);
					if (known !== undefined && Math.abs(known) <= d) continue;
					layerOf.set(n, sign * d);
					found.push(n);
				}
			}
			frontier = found;
		}
	};
	walk(out, depthOut, 1);
	walk(into, depthIn, -1);
	return layout(edges, layerOf, limit, center);
}

/**
 * The project as folders: an edge from folder A to folder B when a file in A imports one in B.
 * A file's folder is its path relative to `root`, cut to `depth` segments (files directly in a
 * cut folder count for it). Paths use `/`.
 */
export function folderEdges(edges: readonly Edge[], root: string, depth = 2): Edge[] {
	const seen = new Set<string>();
	const result: Edge[] = [];
	for (const [from, to] of edges) {
		const a = folderOf(from, root, depth);
		const b = folderOf(to, root, depth);
		if (a === b) continue;
		const key = `${a}\n${b}`;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push([a, b]);
	}
	return result;
}

/** A file's folder relative to `root`, cut to `depth` segments, with `/`; `.` for files directly in `root`. */
export function folderOf(file: string, root: string, depth = 2): string {
	const base = root.replace(/\\/g, '/').replace(/\/$/, '');
	const p = file.replace(/\\/g, '/');
	const relative = p.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? p.slice(base.length + 1) : p;
	const parts = relative.split('/').slice(0, -1);
	return parts.length === 0 ? '.' : parts.slice(0, depth).join('/');
}

/**
 * A whole graph laid out in layers left to right: each node one column right of everything that
 * imports it (longest path), cycles collapsed into one column.
 */
export function layered(edges: readonly Edge[], nodes: readonly string[] = [], limit = 60): LaidOutGraph {
	const cycles = importCycles(edges);
	const componentOf = new Map<string, string>();
	for (const c of cycles) for (const n of c) componentOf.set(n, c[0]!);
	const rep = (n: string) => componentOf.get(n) ?? n;
	const condensed = adjacency(edges.map(([a, b]) => [rep(a), rep(b)] as const).filter(([a, b]) => a !== b));
	for (const n of nodes) if (!condensed.has(rep(n))) condensed.set(rep(n), []);
	// Longest path from the sources, in topological order (Kahn).
	const indegree = new Map<string, number>([...condensed.keys()].map((n) => [n, 0]));
	for (const succ of condensed.values()) for (const s of succ) indegree.set(s, (indegree.get(s) ?? 0) + 1);
	const queue = [...indegree].filter(([, d]) => d === 0).map(([n]) => n).sort();
	const depth = new Map<string, number>(queue.map((n) => [n, 0]));
	while (queue.length > 0) {
		const n = queue.shift()!;
		for (const s of condensed.get(n)!) {
			depth.set(s, Math.max(depth.get(s) ?? 0, depth.get(n)! + 1));
			indegree.set(s, indegree.get(s)! - 1);
			if (indegree.get(s) === 0) queue.push(s);
		}
	}
	const layerOf = new Map<string, number>();
	for (const n of new Set([...nodes, ...edges.flat()])) layerOf.set(n, depth.get(rep(n)) ?? 0);
	return layout(edges, layerOf, limit);
}

/** Rows within each layer: by the average row of the neighbours already placed, then by name. */
function layout(edges: readonly Edge[], layerOf: Map<string, number>, limit: number, keep?: string): LaidOutGraph {
	const byLayer = new Map<number, string[]>();
	for (const [n, l] of layerOf) {
		if (!byLayer.has(l)) byLayer.set(l, []);
		byLayer.get(l)!.push(n);
	}
	let truncated = 0;
	const kept = new Set<string>();
	for (const [l, members] of byLayer) {
		members.sort((a, b) => a.localeCompare(b));
		if (members.length > limit) {
			truncated += members.length - limit;
			const rest = members.filter((m) => m !== keep).slice(0, keep && members.includes(keep) ? limit - 1 : limit);
			byLayer.set(l, keep && members.includes(keep) ? [keep, ...rest] : rest);
		}
		byLayer.get(l)!.forEach((m) => kept.add(m));
	}
	const visible = edges.filter(([a, b]) => kept.has(a) && kept.has(b));
	const neighbours = adjacency([...visible, ...visible.map(([a, b]) => [b, a] as const)]);
	const row = new Map<string, number>();
	const layers = [...byLayer.keys()].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
	for (const l of layers) {
		const members = byLayer.get(l)!;
		const score = (n: string) => {
			const placed = (neighbours.get(n) ?? []).map((m) => row.get(m)).filter((r): r is number => r !== undefined);
			return placed.length > 0 ? placed.reduce((s, r) => s + r, 0) / placed.length : Number.POSITIVE_INFINITY;
		};
		const scores = new Map(members.map((m) => [m, score(m)]));
		members
			.sort((a, b) => scores.get(a)! - scores.get(b)! || a.localeCompare(b))
			.forEach((m, i) => row.set(m, i - (members.length - 1) / 2));
	}
	// Cycles of the whole graph: one may pass through files that aren't shown.
	const cycles = importCycles(edges);
	const inCycle = new Set(cycles.flat());
	const cyclic = cycleEdges(visible, cycles);
	return {
		nodes: [...kept].map((id) => ({ id, layer: layerOf.get(id)!, row: row.get(id)!, inCycle: inCycle.has(id) })),
		edges: visible.map(([from, to]) => ({ from, to, cycle: cyclic.has(`${from}\n${to}`) })),
		truncated,
	};
}
