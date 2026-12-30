// The server side of the Model Context Protocol, as much of it as Vedik's tools need: the
// initialize handshake, ping, tools/list and tools/call, over JSON-RPC 2.0. Transport-free: the
// bridge feeds it lines from stdin and writes the answers to stdout.
import { validate, type ObjectSchema } from './schema.js';
import type { ToolOutput } from './types.js';

/** Newest first. A client asking for one of these gets it; any other gets the newest. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export interface McpToolInfo {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: ObjectSchema;
}

export interface McpClient {
	/** From the client's initialize request, e.g. "claude-code" or "codex-mcp-client". */
	readonly name?: string;
	readonly version?: string;
}

export interface McpHandlerOptions {
	readonly name: string;
	readonly version: string;
	/** Told to the agent once, when it connects. */
	readonly instructions?: string;
	readonly tools: readonly McpToolInfo[];
	/** Runs a tool. Its input has been checked against the tool's schema. Throwing gives the agent the message as a tool error. */
	call(name: string, input: Record<string, unknown>, client: McpClient): Promise<ToolOutput>;
}

export interface McpHandler {
	/** The response to a request, or undefined for a notification (or a response, which a server ignores). */
	handle(message: unknown): Promise<JsonRpcResponse | undefined>;
	readonly client: McpClient;
}

type Id = string | number | null;
export type JsonRpcResponse =
	| { readonly jsonrpc: '2.0'; readonly id: Id; readonly result: unknown }
	| { readonly jsonrpc: '2.0'; readonly id: Id; readonly error: { readonly code: number; readonly message: string } };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export const parseError = (): JsonRpcResponse => ({ jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'Parse error' } });

export function createMcpHandler(options: McpHandlerOptions): McpHandler {
	let client: McpClient = {};
	const ok = (id: Id, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });
	const fail = (id: Id, code: number, message: string): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message } });
	const text = (content: string, isError: boolean) => ({ content: [{ type: 'text', text: content }], isError });

	async function request(id: Id, method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
		switch (method) {
			case 'initialize': {
				const asked = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
				const info = params['clientInfo'] as { name?: unknown; version?: unknown } | undefined;
				client = {
					...(typeof info?.name === 'string' ? { name: info.name } : {}),
					...(typeof info?.version === 'string' ? { version: info.version } : {}),
				};
				return ok(id, {
					protocolVersion: (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: options.name, version: options.version },
					...(options.instructions ? { instructions: options.instructions } : {}),
				});
			}
			case 'ping':
				return ok(id, {});
			case 'tools/list':
				return ok(id, { tools: options.tools });
			case 'tools/call': {
				const name = params['name'];
				const tool = options.tools.find((t) => t.name === name);
				if (typeof name !== 'string' || !tool) return fail(id, INVALID_PARAMS, `Unknown tool: ${String(name)}`);
				const input = params['arguments'] ?? {};
				const problem = validate(tool.inputSchema, input);
				if (problem) return ok(id, text(`Invalid input: ${problem}`, true));
				try {
					const out = await options.call(name, input as Record<string, unknown>, client);
					return ok(id, typeof out === 'string' ? text(out, false) : text(out.content, out.isError));
				} catch (e) {
					return ok(id, text(e instanceof Error ? e.message : String(e), true));
				}
			}
			default:
				return fail(id, METHOD_NOT_FOUND, `Method not found: ${method}`);
		}
	}

	return {
		get client() {
			return client;
		},
		async handle(message) {
			if (typeof message !== 'object' || message === null || Array.isArray(message)) return fail(null, INVALID_REQUEST, 'Invalid request');
			const m = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
			const hasId = 'id' in m && (typeof m.id === 'string' || typeof m.id === 'number');
			if (typeof m.method !== 'string') return hasId ? fail(m.id as Id, INVALID_REQUEST, 'Invalid request') : undefined;
			if (!hasId) return undefined; // notifications/initialized, notifications/cancelled
			const params = typeof m.params === 'object' && m.params !== null ? (m.params as Record<string, unknown>) : {};
			return request(m.id as Id, m.method, params);
		},
	};
}
