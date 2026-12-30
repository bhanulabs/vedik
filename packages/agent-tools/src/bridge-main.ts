// The MCP server an agent starts (Claude Code, Codex): `Vedik.exe agent-bridge.js` with
// ELECTRON_RUN_AS_NODE=1, speaking MCP over stdio. It holds no index itself: each tool call goes
// to the Vedik window that has the agent's project open, over a local HTTP port with a per-window
// token (see instances.ts). The tool list is built in, so the agent sees the tools even before
// Vedik is opened; calls made then say to open the project in Vedik.
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pickInstance, readInstances, type VedikInstance } from './instances.js';
import { createMcpHandler, parseError, type McpClient } from './mcp.js';
import type { EditorPort } from './ports.js';
import { createTools } from './tools.js';
import type { ToolOutput } from './types.js';

declare const VEDIK_VERSION: string | undefined;

const dir = process.env['VEDIK_MCP_DIR'] || join(homedir(), '.vedik', 'run');
const version = typeof VEDIK_VERSION === 'string' ? VEDIK_VERSION : '0.0.0';

// The tools' names, descriptions and schemas. Running them happens in the Vedik window.
const unused = new Proxy({}, { get: () => { throw new Error('runs in Vedik'); } }) as EditorPort;
const tools = createTools(unused).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));

const INSTRUCTIONS = [
	"Vedik is the editor the user has this project open in. These tools answer from Vedik's project index (Tree-sitter parsed, kept current as files change, unsaved edits included) and from its debugger.",
	'Prefer them over text search for code structure: find_symbols to locate declarations, find_usages for every use of an identifier, call_hierarchy and type_hierarchy, dependencies for imports.',
	'Before changing a class, interface, function or method, call analyze_impact: it lists implementations, overrides, usages by file, dependent modules and related tests.',
	'editor_context tells you what the user is looking at. debug_state and debug_evaluate work while the user has a paused debug session; the user approves each evaluation in Vedik.',
	'Usages resolve by name, so a shared name can include unrelated declarations: say so when it matters.',
].join(' ');

function post(instance: VedikInstance, body: unknown): Promise<ToolOutput> {
	const data = Buffer.from(JSON.stringify(body));
	return new Promise((resolve, reject) => {
		const req = request(
			{ host: '127.0.0.1', port: instance.port, path: '/call', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length, authorization: `Bearer ${instance.token}` } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					if (res.statusCode !== 200) return reject(new Error(`Vedik answered ${res.statusCode}: ${text}`));
					try {
						resolve(JSON.parse(text) as ToolOutput);
					} catch {
						reject(new Error('Vedik sent an answer that is not JSON.'));
					}
				});
			},
		);
		req.on('error', (e) => reject(new Error(`Can't reach Vedik (${e.message}). Is the window still open?`)));
		req.end(data);
	});
}

async function call(name: string, input: Record<string, unknown>, client: McpClient): Promise<ToolOutput> {
	const cwd = process.cwd();
	const picked = pickInstance(readInstances(dir), cwd);
	if (!picked) return { content: `Vedik isn't running. Open ${cwd} in Vedik to use its project index.`, isError: true };
	const out = await post(picked.instance, { name, input, client: client.name ?? 'an agent' });
	if (picked.matched) return out;
	const note = `[Vedik doesn't have ${cwd} open; this answer is from its window with ${picked.instance.folders.join(', ') || 'no folder'}.]`;
	return typeof out === 'string' ? `${note}\n${out}` : { content: `${note}\n${out.content}`, isError: out.isError };
}

const handler = createMcpHandler({ name: 'vedik', version, instructions: INSTRUCTIONS, tools, call });

const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + '\n');
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
// When the agent closes stdin, answer the calls still running, then exit.
let pending = 0;
let closed = false;
const settle = () => {
	if (closed && pending === 0) process.exit(0);
};
lines.on('line', (line) => {
	if (line.trim() === '') return;
	let message: unknown;
	try {
		message = JSON.parse(line);
	} catch {
		send(parseError());
		return;
	}
	pending++;
	void handler
		.handle(message)
		.then((response) => response && send(response))
		.finally(() => {
			pending--;
			settle();
		});
});
lines.on('close', () => {
	closed = true;
	settle();
});
