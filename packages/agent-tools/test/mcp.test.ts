import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createMcpHandler, pickInstance, readInstances, removeFromClaudeConfig, removeFromCodexConfig, upsertClaudeConfig, upsertCodexConfig, type McpServerEntry, type VedikInstance } from '../src/index.js';

describe('the MCP handler', () => {
	const calls: unknown[] = [];
	const handler = createMcpHandler({
		name: 'vedik',
		version: '1.0.0',
		instructions: 'Use the index.',
		tools: [{ name: 'find_usages', description: 'Usages', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } }],
		call: async (name, input, client) => {
			calls.push([name, input, client.name]);
			if (input['name'] === 'boom') throw new Error('index stopped');
			return input['name'] === 'none' ? { content: 'No occurrences.', isError: true } : '3 occurrence(s)';
		},
	});
	const rpc = (id: number, method: string, params?: unknown) => handler.handle({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });

	it('negotiates the protocol version and remembers the client', async () => {
		expect(await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1' } })).toEqual({
			jsonrpc: '2.0',
			id: 1,
			result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'vedik', version: '1.0.0' }, instructions: 'Use the index.' },
		});
		expect(handler.client).toEqual({ name: 'claude-code', version: '2.1' });
		const future = (await rpc(2, 'initialize', { protocolVersion: '2099-01-01', clientInfo: { name: 'claude-code', version: '2.1' } })) as { result: { protocolVersion: string } };
		expect(future.result.protocolVersion).toBe('2025-11-25');
	});

	it('answers notifications with nothing, and unknown methods with an error', async () => {
		expect(await handler.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
		expect(await rpc(3, 'ping')).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
		expect(await rpc(4, 'resources/list')).toEqual({ jsonrpc: '2.0', id: 4, error: { code: -32601, message: 'Method not found: resources/list' } });
		expect(await handler.handle('nonsense')).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
	});

	it('lists and calls tools, checking input first; failures are tool errors', async () => {
		const list = (await rpc(5, 'tools/list')) as { result: { tools: { name: string }[] } };
		expect(list.result.tools.map((t) => t.name)).toEqual(['find_usages']);
		const text = async (args: unknown) => ((await rpc(6, 'tools/call', { name: 'find_usages', arguments: args })) as { result: unknown }).result;
		expect(await text({ name: 'load' })).toEqual({ content: [{ type: 'text', text: '3 occurrence(s)' }], isError: false });
		expect(await text({ name: 'none' })).toEqual({ content: [{ type: 'text', text: 'No occurrences.' }], isError: true });
		expect(await text({ name: 'boom' })).toEqual({ content: [{ type: 'text', text: 'index stopped' }], isError: true });
		expect(await text({})).toEqual({ content: [{ type: 'text', text: 'Invalid input: input.name is required' }], isError: true });
		expect(await rpc(7, 'tools/call', { name: 'run_shell', arguments: {} })).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32602, message: 'Unknown tool: run_shell' } });
		expect(calls).toEqual([
			['find_usages', { name: 'load' }, 'claude-code'],
			['find_usages', { name: 'none' }, 'claude-code'],
			['find_usages', { name: 'boom' }, 'claude-code'],
		]);
	});
});

describe("the agents' settings files", () => {
	const entry: McpServerEntry = { command: 'C:\\Program Files\\Vedik\\Vedik.exe', args: ['C:\\Vedik\\agent-bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1', VEDIK_MCP_DIR: 'C:\\Users\\me\\.vedik\\run' } };

	it("adds Vedik to Claude Code's mcpServers, keeping everything else, and only writes when it changes", () => {
		const before = JSON.stringify({ numStartups: 3, mcpServers: { github: { type: 'http', url: 'https://x' } }, projects: { a: {} } }, null, 2);
		const after = upsertClaudeConfig(before, 'vedik', entry)!;
		const parsed = JSON.parse(after);
		expect(Object.keys(parsed)).toEqual(['numStartups', 'mcpServers', 'projects']);
		expect(parsed.mcpServers).toEqual({ github: { type: 'http', url: 'https://x' }, vedik: { type: 'stdio', command: entry.command, args: entry.args, env: entry.env } });
		expect(after.split('\n')[1]).toBe('  "numStartups": 3,');
		expect(upsertClaudeConfig(after, 'vedik', entry)).toBeUndefined();
		expect(JSON.parse(upsertClaudeConfig(undefined, 'vedik', entry)!).mcpServers.vedik.command).toBe(entry.command);
		expect(() => upsertClaudeConfig('{ broken', 'vedik', entry)).toThrow();
		expect(JSON.parse(removeFromClaudeConfig(after, 'vedik')!).mcpServers).toEqual({ github: { type: 'http', url: 'https://x' } });
		expect(removeFromClaudeConfig(before, 'vedik')).toBeUndefined();
	});

	it("adds, updates and removes Vedik's table in Codex's config.toml, leaving the rest alone", () => {
		const before = 'model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n';
		const added = upsertCodexConfig(before, 'vedik', entry)!;
		expect(added).toBe(
			'model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n\n[mcp_servers.vedik]\n# Added by Vedik: its project index, for Codex. Vedik: Disconnect AI Agents removes it.\n' +
				'command = "C:\\\\Program Files\\\\Vedik\\\\Vedik.exe"\nargs = ["C:\\\\Vedik\\\\agent-bridge.js"]\nenv = { ELECTRON_RUN_AS_NODE = "1", VEDIK_MCP_DIR = "C:\\\\Users\\\\me\\\\.vedik\\\\run" }\n',
		);
		expect(upsertCodexConfig(added, 'vedik', entry)).toBeUndefined();
		// Vedik moved: the table is replaced in place, a later table stays.
		const withLater = added + '\n# profiles\n[profiles.fast]\nmodel = "gpt-5-mini"\n';
		const moved = upsertCodexConfig(withLater, 'vedik', { ...entry, command: 'D:\\Vedik.exe' })!;
		expect(moved).toContain('command = "D:\\\\Vedik.exe"');
		expect(moved).not.toContain('Program Files');
		expect(moved.endsWith('\n# profiles\n[profiles.fast]\nmodel = "gpt-5-mini"\n')).toBe(true);
		// A hand-written sub-table goes with it.
		const subTable = '[mcp_servers.vedik]\ncommand = "old"\n\n[mcp_servers.vedik.env]\nA = "1"\n\n[other]\nx = 1\n';
		expect(removeFromCodexConfig(subTable, 'vedik')).toBe('[other]\nx = 1\n');
		expect(removeFromCodexConfig(withLater, 'vedik')).toBe('model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n\n# profiles\n[profiles.fast]\nmodel = "gpt-5-mini"\n');
		expect(removeFromCodexConfig(before, 'vedik')).toBeUndefined();
		expect(upsertCodexConfig(undefined, 'vedik', entry)!.startsWith('[mcp_servers.vedik]\n')).toBe(true);
		expect(upsertCodexConfig(before.replace(/\n/g, '\r\n'), 'vedik', entry)!).toContain('\r\n[mcp_servers.vedik]\r\n');
	});
});

describe('finding the Vedik window', () => {
	const dir = mkdtempSync(join(tmpdir(), 'vedik-instances-'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));
	const win = (pid: number, folders: string[], focusedAt: number): VedikInstance => ({ pid, port: 1000 + pid, token: 't', folders, focusedAt });

	it('reads the running windows, skipping dead processes and junk', () => {
		writeFileSync(join(dir, '11.json'), JSON.stringify(win(11, ['C:\\shop'], 1)));
		writeFileSync(join(dir, '12.json'), JSON.stringify(win(12, ['C:\\other'], 2)));
		writeFileSync(join(dir, '13.json'), '{ half-writ');
		writeFileSync(join(dir, 'notes.txt'), 'x');
		expect(readInstances(dir, (pid) => pid === 11).map((i) => i.pid)).toEqual([11]);
		expect(readInstances(join(dir, 'missing'))).toEqual([]);
	});

	it('picks the deepest folder containing the agent, then the most recently focused', () => {
		const list = [win(1, ['C:\\work'], 5), win(2, ['C:\\work\\shop'], 1), win(3, ['C:\\work\\shop'], 9), win(4, ['D:\\else'], 20)];
		expect(pickInstance(list, 'C:\\Work\\Shop\\api', 'win32')).toEqual({ instance: list[2], matched: true });
		expect(pickInstance(list, 'C:\\work\\docs', 'win32')).toEqual({ instance: list[0], matched: true });
		expect(pickInstance(list, 'E:\\nowhere', 'win32')).toEqual({ instance: list[3], matched: false });
		expect(pickInstance([], 'C:\\work', 'win32')).toBeUndefined();
		expect(pickInstance([win(1, ['/home/me/Shop'], 1)], '/home/me/shop', 'linux')!.matched).toBe(false);
	});
});
