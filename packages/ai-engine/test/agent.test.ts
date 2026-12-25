import Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { Agent, defineTool, FALLBACK_BETA, type AgentEvent, type AgentOptions, type ApprovalRequest, type AuditEntry } from '../src/index.js';
import { startFakeMessagesApi, type FakeApi, type FakeResponse } from '../src/testing/fake-api.js';

let api: FakeApi | undefined;
afterEach(async () => {
	await api?.close();
	api = undefined;
});

const ran: string[] = [];
const echo = defineTool<{ text: string }>({
	name: 'echo',
	description: 'Echo text back.',
	input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
	risk: 'read',
	label: (i) => `Echo ${i.text}`,
	run: async (i) => {
		ran.push(`echo:${i.text}`);
		return `echoed ${i.text}`;
	},
});
const write = defineTool<{ path: string }>({
	name: 'write',
	description: 'Write a file.',
	input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
	risk: 'edit',
	label: (i) => `Write ${i.path}`,
	prepare: async (i) => ({ kind: 'diff', path: i.path, relativePath: i.path, before: 'a', after: 'b', isNew: false, added: 1, removed: 1 }),
	run: async (i, ctx) => {
		ran.push(`write:${i.path}:${ctx.preview?.kind}`);
		return `wrote ${i.path}`;
	},
});
const evaluate = defineTool<{ expression: string }>({
	name: 'evaluate',
	description: 'Evaluate.',
	input_schema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
	risk: 'debug',
	alwaysAsk: true,
	label: (i) => i.expression,
	run: async (i) => {
		ran.push(`eval:${i.expression}`);
		return '42';
	},
});

async function setup(script: FakeResponse[], overrides: Partial<AgentOptions> = {}) {
	ran.length = 0;
	api = await startFakeMessagesApi(script);
	const events: AgentEvent[] = [];
	const asked: ApprovalRequest[] = [];
	const audit: AuditEntry[] = [];
	const agent = new Agent({
		client: new Anthropic({ apiKey: 'test-key', baseURL: api.url, maxRetries: 0 }),
		model: 'claude-opus-5-6',
		effort: 'medium',
		maxTokens: 64000,
		system: 'You are a test.',
		tools: [echo, write, evaluate],
		approvals: { edit: 'ask', run: 'ask' },
		approve: async (r) => {
			asked.push(r);
			return { decision: 'allow' };
		},
		onEvent: (e) => events.push(e),
		audit: (e) => audit.push(e),
		chatId: 'chat-1',
		...overrides,
	});
	return { agent, events, asked, audit, api: api! };
}

const text = (events: AgentEvent[]) => events.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join('');

describe('Agent', () => {
	it('streams an answer and sends the request Vedik intends', async () => {
		const { agent, events, api } = await setup([{ content: [{ type: 'thinking', thinking: 'Considering.' }, { type: 'text', text: 'Hello from the fake API.' }] }]);
		expect(await agent.send('Hi')).toBe('end');
		expect(text(events)).toBe('Hello from the fake API.');
		expect(events.some((e) => e.type === 'thinking' && e.text === 'Considering.')).toBe(true);
		const body = api.requests[0]!.body;
		expect(body.model).toBe('claude-opus-5-6');
		expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
		expect(body.output_config).toEqual({ effort: 'medium' });
		expect(body.cache_control).toEqual({ type: 'ephemeral' });
		expect(body.fallbacks).toBe('default');
		expect(String(api.requests[0]!.headers['anthropic-beta'])).toContain(FALLBACK_BETA);
		expect(body.system).toEqual([{ type: 'text', text: 'You are a test.' }]);
		expect((body.tools as { name: string; eager_input_streaming?: boolean }[]).map((t) => [t.name, t.eager_input_streaming])).toEqual([
			['echo', true],
			['write', true],
			['evaluate', true],
		]);
		// The whole response, thinking included, is kept for the next request.
		expect(agent.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
		expect((agent.messages[1]!.content as { type: string }[]).map((b) => b.type)).toEqual(['thinking', 'text']);
	});

	it('runs read tools without asking and sends the results back', async () => {
		const { agent, events, asked, api, audit } = await setup([
			{ content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'toolu_1', name: 'echo', input: { text: 'one' } }] },
			{ content: [{ type: 'text', text: 'It said one.' }] },
		]);
		expect(await agent.send('Echo one')).toBe('end');
		expect(ran).toEqual(['echo:one']);
		expect(asked).toEqual([]);
		const second = api.requests[1]!.body.messages;
		expect(second.at(-1)).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'echoed one' }] });
		expect(events.find((e) => e.type === 'toolEnd')).toMatchObject({ id: 'toolu_1', ok: true, decision: 'auto', summary: 'echoed one' });
		expect(audit.filter((a) => a.kind === 'tool')).toMatchObject([{ chat: 'chat-1', tool: 'echo', risk: 'read', input: { text: 'one' }, decision: 'auto', ok: true }]);
		expect(audit.filter((a) => a.kind === 'request')).toHaveLength(2);
	});

	it('asks before edits, shows the preview, and remembers "allow for this chat"', async () => {
		const answers = [{ decision: 'allowForChat' as const }];
		const { agent, asked } = await setup(
			[
				{ content: [{ type: 'tool_use', name: 'write', input: { path: 'a.ts' } }] },
				{ content: [{ type: 'tool_use', name: 'write', input: { path: 'b.ts' } }] },
				{ content: [{ type: 'text', text: 'Both written.' }] },
			],
			{ approve: async (r) => (asked.push(r), answers.shift() ?? { decision: 'deny' }) },
		);
		expect(await agent.send('Write two files')).toBe('end');
		expect(asked).toHaveLength(1);
		expect(asked[0]).toMatchObject({ tool: 'write', label: 'Write a.ts', risk: 'edit', canAllowForChat: true, preview: { kind: 'diff', added: 1 } });
		expect(ran).toEqual(['write:a.ts:diff', 'write:b.ts:diff']);
	});

	it('tells Claude when the user denies a call, with their reason', async () => {
		const { agent, api } = await setup(
			[{ content: [{ type: 'tool_use', id: 'toolu_w', name: 'write', input: { path: 'a.ts' } }] }, { content: [{ type: 'text', text: 'OK, not writing.' }] }],
			{ approve: async () => ({ decision: 'deny', message: 'use b.ts instead' }) },
		);
		expect(await agent.send('Write')).toBe('end');
		expect(ran).toEqual([]);
		expect(api.requests[1]!.body.messages.at(-1)!.content).toEqual([
			{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'The user denied this write call. They said: use b.ts instead', is_error: true },
		]);
	});

	it('allows by policy, but debugger evaluation asks every time', async () => {
		const { agent, asked } = await setup(
			[
				{ content: [{ type: 'tool_use', name: 'write', input: { path: 'a.ts' } }, { type: 'tool_use', name: 'evaluate', input: { expression: 'x' } }] },
				{ content: [{ type: 'tool_use', name: 'evaluate', input: { expression: 'y' } }] },
				{ content: [{ type: 'text', text: 'Done.' }] },
			],
			{ approvals: { edit: 'allow', run: 'allow' }, approve: async (r) => (asked.push(r), { decision: 'allowForChat' }) },
		);
		await agent.send('Go');
		expect(asked.map((a) => [a.tool, a.canAllowForChat])).toEqual([
			['evaluate', false],
			['evaluate', false],
		]);
		expect(ran).toEqual(['write:a.ts:diff', 'eval:x', 'eval:y']);
	});

	it("doesn't run a call whose input doesn't match the schema", async () => {
		const { agent, api } = await setup([{ content: [{ type: 'tool_use', id: 'toolu_bad', name: 'echo', input: { text: 5 } }] }, { content: [{ type: 'text', text: 'Retrying.' }] }]);
		await agent.send('Echo');
		expect(ran).toEqual([]);
		const result = (api.requests[1]!.body.messages.at(-1)!.content as { content: string; is_error: boolean }[])[0]!;
		expect(result.is_error).toBe(true);
		expect(JSON.parse(result.content)).toEqual({ INVALID_JSON: '{"text":5}', problem: 'input.text must be a string' });
	});

	it('cancels while waiting for approval and keeps the conversation valid', async () => {
		const controller = new AbortController();
		const { agent } = await setup([{ content: [{ type: 'tool_use', id: 'toolu_c', name: 'write', input: { path: 'a.ts' } }, { type: 'tool_use', id: 'toolu_d', name: 'echo', input: { text: 'later' } }] }], {
			approve: async () => {
				controller.abort();
				return { decision: 'allow' };
			},
		});
		expect(await agent.send('Write', controller.signal)).toBe('cancelled');
		expect(ran).toEqual([]);
		const last = agent.messages.at(-1)!;
		expect(last.role).toBe('user');
		expect((last.content as { tool_use_id: string; is_error: boolean }[]).map((r) => [r.tool_use_id, r.is_error])).toEqual([
			['toolu_c', true],
			['toolu_d', true],
		]);
	});

	it('reports an invalid key as an auth error', async () => {
		const { agent, events } = await setup([{ content: [], status: 401, errorMessage: 'invalid x-api-key' }]);
		expect(await agent.send('Hi')).toBe('error');
		expect(events.find((e) => e.type === 'error')).toEqual({ type: 'error', kind: 'auth', message: 'invalid x-api-key' });
	});

	it('stops on a refusal without running its tools', async () => {
		const { agent, events } = await setup([{ content: [{ type: 'tool_use', name: 'echo', input: { text: 'x' } }], stop_reason: 'refusal' }]);
		expect(await agent.send('Hi')).toBe('refused');
		expect(ran).toEqual([]);
		expect(events.some((e) => e.type === 'notice' && e.message.startsWith('Claude declined'))).toBe(true);
	});

	it("doesn't run a tool call cut off at max_tokens", async () => {
		const { agent } = await setup([{ content: [{ type: 'tool_use', name: 'echo', input: { text: 'x' } }], stop_reason: 'max_tokens' }]);
		expect(await agent.send('Hi')).toBe('truncated');
		expect(ran).toEqual([]);
		expect(agent.messages.map((m) => m.role)).toEqual(['user']);
	});

	it('leaves out eager input streaming and fallbacks when asked to', async () => {
		const { agent, api } = await setup([{ content: [{ type: 'text', text: 'ok' }] }], { eagerInputStreaming: false, fallbacks: false });
		await agent.send('Hi');
		const body = api.requests[0]!.body;
		expect(body.fallbacks).toBeUndefined();
		expect((body.tools as { eager_input_streaming?: boolean }[]).every((t) => t.eager_input_streaming === undefined)).toBe(true);
	});
});
