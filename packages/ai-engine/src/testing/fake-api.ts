// A stand-in for the Messages API that streams scripted responses, for tests that must not call
// (or pay for) the real API. Point the SDK at it with baseURL.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeBlock =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'thinking'; readonly thinking: string }
	| { readonly type: 'tool_use'; readonly name: string; readonly input: unknown; readonly id?: string };

export interface FakeResponse {
	readonly content: readonly FakeBlock[];
	readonly stop_reason?: string;
	readonly model?: string;
	readonly usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
	/** Answer with this HTTP error instead (e.g. 401 for a bad key). */
	readonly status?: number;
	readonly errorMessage?: string;
}

export interface RecordedRequest {
	readonly headers: IncomingMessage['headers'];
	readonly body: {
		model: string;
		messages: { role: string; content: unknown }[];
		system?: unknown;
		tools?: { name: string }[];
		[key: string]: unknown;
	};
}

export interface FakeApi {
	readonly url: string;
	readonly requests: RecordedRequest[];
	close(): Promise<void>;
}

/** Serve `script` in order (or from a function of the request). Unscripted requests get a short text answer. */
export async function startFakeMessagesApi(script: readonly FakeResponse[] | ((request: RecordedRequest, n: number) => FakeResponse)): Promise<FakeApi> {
	const requests: RecordedRequest[] = [];
	let ids = 0;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) {
				res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not found' } }));
				return;
			}
			const request: RecordedRequest = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
			requests.push(request);
			const n = requests.length - 1;
			const response = typeof script === 'function' ? script(request, n) : (script[n] ?? { content: [{ type: 'text', text: 'Done.' }] });
			if (response.status) {
				const type = response.status === 401 ? 'authentication_error' : response.status === 429 ? 'rate_limit_error' : 'invalid_request_error';
				res.writeHead(response.status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type, message: response.errorMessage ?? 'error' } }));
				return;
			}
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
			const model = response.model ?? request.body.model;
			const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...response.usage };
			send('message_start', {
				type: 'message_start',
				message: { id: `msg_fake_${++ids}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } },
			});
			response.content.forEach((block, index) => {
				if (block.type === 'text') {
					send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
					for (const piece of pieces(block.text)) send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
				} else if (block.type === 'thinking') {
					send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
					send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: block.thinking } });
					send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'fake-signature' } });
				} else {
					const id = block.id ?? `toolu_fake_${++ids}`;
					send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: block.name, input: {} } });
					for (const piece of pieces(JSON.stringify(block.input))) send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } });
				}
				send('content_block_stop', { type: 'content_block_stop', index });
			});
			const stop = response.stop_reason ?? (response.content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
			send('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
			send('message_stop', { type: 'message_stop' });
			res.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

function pieces(text: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < text.length; i += 12) out.push(text.slice(i, i + 12));
	return out.length > 0 ? out : [''];
}
