import { describe, expect, it } from 'vitest';
import { folderEdges, importCycles, layered, neighbourhood, type Edge } from '../src/index.js';

const E = (s: string): Edge[] => s.split(/\s+/).filter(Boolean).map((p) => p.split('>') as unknown as Edge);

describe('importCycles', () => {
	it('finds cycles of any length and self-imports, not DAG diamonds', () => {
		const edges = E('a>b b>c c>a c>d d>e e>d f>f x>y x>z y>w z>w');
		expect(importCycles(edges)).toEqual([['a', 'b', 'c'], ['d', 'e'], ['f']]);
	});

	it('handles a long chain without recursion limits', () => {
		const edges: Edge[] = Array.from({ length: 20000 }, (_, i) => [`n${i}`, `n${i + 1}`]);
		edges.push(['n20000', 'n0']);
		expect(importCycles(edges)[0]).toHaveLength(20001);
	});
});

describe('neighbourhood', () => {
	const edges = E('main>app app>repo app>ui repo>http ui>widgets test>app other>repo');
	const columns = (g: ReturnType<typeof neighbourhood>) =>
		Object.fromEntries([...new Set(g.nodes.map((n) => n.layer))].sort((a, b) => a - b).map((l) => [l, g.nodes.filter((n) => n.layer === l).sort((a, b) => a.row - b.row).map((n) => n.id)]));

	it('importers left, imports right, by depth', () => {
		expect(columns(neighbourhood(edges, 'app', 1, 1))).toEqual({ '-1': ['main', 'test'], 0: ['app'], 1: ['repo', 'ui'] });
		expect(columns(neighbourhood(edges, 'app', 2, 1))).toEqual({ '-1': ['main', 'test'], 0: ['app'], 1: ['repo', 'ui'], 2: ['http', 'widgets'] });
		const g = neighbourhood(edges, 'app', 1, 1);
		expect(g.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['app>repo', 'app>ui', 'main>app', 'test>app']);
	});

	it('marks a cycle through files not shown, and limits columns', () => {
		const g = neighbourhood(E('a>b b>c c>a a>x1 a>x2 a>x3'), 'a', 1, 0, 2);
		expect(g.nodes.find((n) => n.id === 'a')?.inCycle).toBe(true);
		expect(g.edges.find((e) => e.to === 'b')?.cycle).toBe(true);
		expect(g.truncated).toBe(2);
		expect(g.nodes.filter((n) => n.layer === 1)).toHaveLength(2);
	});
});

describe('folderEdges and layered', () => {
	it('folds files into folders, dropping edges inside one', () => {
		const edges: Edge[] = [
			['C:\\p\\lib\\ui\\home.dart', 'C:\\p\\lib\\data\\repo.dart'],
			['C:\\p\\lib\\ui\\list.dart', 'C:\\p\\lib\\data\\api\\http.dart'],
			['C:\\p\\lib\\ui\\home.dart', 'C:\\p\\lib\\ui\\list.dart'],
			['C:\\p\\main.dart', 'C:\\p\\lib\\ui\\home.dart'],
		];
		expect(folderEdges(edges, 'C:\\p', 2)).toEqual([['lib/ui', 'lib/data'], ['.', 'lib/ui']]);
	});

	it('puts each node right of what imports it; a cycle shares a column', () => {
		const g = layered(E('main>ui ui>data data>core ui>core core>util util>core'), ['lonely']);
		const layer = Object.fromEntries(g.nodes.map((n) => [n.id, n.layer]));
		expect(layer).toMatchObject({ main: 0, lonely: 0, ui: 1, data: 2, core: 3, util: 3 });
		expect(g.edges.filter((e) => e.cycle).map((e) => `${e.from}>${e.to}`).sort()).toEqual(['core>util', 'util>core']);
	});
});
