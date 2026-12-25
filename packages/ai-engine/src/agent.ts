// The tool loop: stream a request, run the tools Claude asks for (asking the user first when the
// policy says so), send the results back, repeat until Claude ends its turn. The conversation is
// append-only, as preserved thinking requires: every response is added whole, never edited.
import Anthropic from '@anthropic-ai/sdk';
import { validate } from './schema.js';
import type {
	AgentEvent,
	AgentTool,
	ApprovalAnswer,
	ApprovalPolicy,
	ApprovalRequest,
	AuditEntry,
	Decision,
	Effort,
	ErrorKind,
	ToolOutput,
	ToolPreview,
	TurnOutcome,
	UsageSummary,
} from './types.js';

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
type Message = Anthropic.Beta.BetaMessage;

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Tool output past this many characters is cut, with a note telling Claude how to read the rest. */
const MAX_TOOL_OUTPUT = 60_000;
/** Retries of a turn whose stream broke off without an API error (a dropped connection, unparseable tool input). */
const STREAM_RETRIES = 2;

export interface AgentOptions {
	readonly client: Anthropic;
	readonly model: string;
	readonly effort: Effort;
	readonly maxTokens: number;
	/** Fixed for the chat, so the prompt cache keeps working. */
	readonly system: string;
	readonly tools: readonly AgentTool[];
	readonly approvals: ApprovalPolicy;
	approve(request: ApprovalRequest): Promise<ApprovalAnswer>;
	onEvent(event: AgentEvent): void;
	audit?(entry: AuditEntry): void;
	/** Id written to the audit log. */
	readonly chatId?: string;
	/** Stream tool inputs as they're generated (default true). Leave off behind proxies that reject the field. */
	readonly eagerInputStreaming?: boolean;
	/** Ask the API to retry on its default fallback model when the model declines (default true). */
	readonly fallbacks?: boolean;
	/** Model requests in one turn before Vedik stops it (default 60). */
	readonly maxRequests?: number;
}

export class Agent {
	readonly #o: AgentOptions;
	readonly #messages: MessageParam[] = [];
	readonly #allowedForChat = new Set<string>();
	#busy = false;

	constructor(options: AgentOptions) {
		this.#o = options;
	}

	/** The conversation so far, as sent to the API. */
	get messages(): readonly MessageParam[] {
		return this.#messages;
	}

	get busy(): boolean {
		return this.#busy;
	}

	/** Send a user message and run the turn to its end: Claude's answer, a cancel, an error. */
	async send(content: string | ContentBlockParam[], signal: AbortSignal = new AbortController().signal): Promise<TurnOutcome> {
		if (this.#busy) throw new Error('Claude is still answering the last message');
		this.#busy = true;
		try {
			this.#messages.push({ role: 'user', content });
			return await this.#turn(signal);
		} finally {
			this.#busy = false;
		}
	}

	async #turn(signal: AbortSignal): Promise<TurnOutcome> {
		const max = this.#o.maxRequests ?? 60;
		for (let n = 1; n <= max; n++) {
			if (signal.aborted) return 'cancelled';
			this.#emit({ type: 'request', n });
			let message: Message;
			try {
				message = await this.#request(signal);
			} catch (error) {
				if (signal.aborted || error instanceof Anthropic.APIUserAbortError) return 'cancelled';
				this.#emit({ type: 'error', kind: errorKind(error), message: errorMessage(error) });
				return 'error';
			}
			this.#reportUsage(message);
			for (const block of message.content) {
				if (block.type === 'fallback') this.#emit({ type: 'fallback', from: block.from.model, to: block.to.model });
			}
			const stop = message.stop_reason as string | null;
			if (stop === 'pause_turn') {
				this.#messages.push({ role: 'assistant', content: message.content });
				continue;
			}
			if (stop === 'refusal') {
				this.#emit({ type: 'notice', message: refusalNotice(message) });
				return 'refused';
			}
			const calls = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
			if (stop === 'tool_use' && calls.length > 0) {
				this.#messages.push({ role: 'assistant', content: message.content });
				const results = await this.#runTools(calls, signal);
				this.#messages.push({ role: 'user', content: results });
				if (signal.aborted) return 'cancelled';
				continue;
			}
			if (stop === 'max_tokens') {
				// A tool call cut off mid-input can't run; a cut-off answer is kept as far as it got.
				if (calls.length > 0) {
					this.#emit({ type: 'notice', message: 'Claude ran out of output space while writing a tool call. Ask again, or raise `ai.maxTokens` in your config.' });
					return 'truncated';
				}
				this.#messages.push({ role: 'assistant', content: message.content });
				this.#emit({ type: 'notice', message: 'The answer was cut off at the output limit (`ai.maxTokens`).' });
				return 'truncated';
			}
			if (stop === 'end_turn' || stop === 'stop_sequence' || calls.length === 0) {
				this.#messages.push({ role: 'assistant', content: message.content });
				return 'end';
			}
			// Any other stop (schema_enforcement_failed, an unknown reason) can leave calls that must not run.
			this.#emit({ type: 'notice', message: `Claude stopped early (${stop ?? 'no reason given'}). Ask again to continue.` });
			return 'error';
		}
		this.#emit({ type: 'notice', message: `Stopped after ${max} requests in one turn. Send a message to let Claude continue.` });
		return 'limit';
	}

	async #request(signal: AbortSignal): Promise<Message> {
		const o = this.#o;
		const eager = o.eagerInputStreaming !== false;
		const tools = o.tools.map((t) => ({
			name: t.name,
			description: t.description,
			input_schema: t.input_schema as unknown as Anthropic.Beta.BetaTool.InputSchema,
			...(eager ? { eager_input_streaming: true } : {}),
		}));
		for (let attempt = 0; ; attempt++) {
			const stream = o.client.beta.messages.stream(
				{
					model: o.model,
					max_tokens: o.maxTokens,
					system: [{ type: 'text', text: o.system }],
					messages: [...this.#messages],
					tools,
					thinking: { type: 'adaptive', display: 'summarized' },
					output_config: { effort: o.effort },
					cache_control: { type: 'ephemeral' },
					...(o.fallbacks !== false ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
				},
				{ signal },
			);
			stream.on('text', (delta) => this.#emit({ type: 'text', delta }));
			stream.on('contentBlock', (block) => {
				if (block.type === 'thinking' && block.thinking.trim() !== '') this.#emit({ type: 'thinking', text: block.thinking });
			});
			try {
				return await stream.finalMessage();
			} catch (error) {
				// API errors (auth, rate limits, the user's cancel) are final; the SDK already retried
				// what can be retried. A stream that broke off otherwise is asked again.
				if (error instanceof Anthropic.APIError || signal.aborted || attempt >= STREAM_RETRIES) throw error;
				this.#emit({ type: 'notice', message: 'The response broke off; asking again.' });
			}
		}
	}

	async #runTools(calls: readonly Anthropic.Beta.BetaToolUseBlock[], signal: AbortSignal): Promise<ToolResult[]> {
		const results: ToolResult[] = [];
		for (const call of calls) {
			results.push(await this.#runTool(call, signal));
		}
		return results;
	}

	async #runTool(call: Anthropic.Beta.BetaToolUseBlock, signal: AbortSignal): Promise<ToolResult> {
		const started = Date.now();
		const input = (typeof call.input === 'object' && call.input !== null ? call.input : {}) as Record<string, unknown>;
		const tool = this.#o.tools.find((t) => t.name === call.name);
		const label = tool ? safeLabel(tool, input) : call.name;
		this.#emit({ type: 'toolStart', id: call.id, name: call.name, label, risk: tool?.risk ?? 'read', input });
		const finish = (decision: Decision, output: ToolOutput): ToolResult => {
			const content = typeof output === 'string' ? output : output.content;
			const isError = typeof output !== 'string' && output.isError;
			const capped = capOutput(content);
			const ms = Date.now() - started;
			this.#emit({ type: 'toolEnd', id: call.id, ok: !isError, decision, summary: summarize(capped), ms });
			this.#o.audit?.({
				time: new Date(started).toISOString(),
				chat: this.#o.chatId ?? '',
				kind: 'tool',
				tool: call.name,
				...(tool ? { risk: tool.risk } : {}),
				input,
				decision,
				ok: !isError,
				ms,
				result: capped.slice(0, 2000),
			});
			return { type: 'tool_result', tool_use_id: call.id, content: capped, ...(isError ? { is_error: true } : {}) };
		};

		if (signal.aborted) return finish('cancelled', { content: 'Cancelled by the user before it ran.', isError: true });
		if (!tool) return finish('unknown', { content: `There is no tool named "${call.name}".`, isError: true });
		const problem = validate(tool.input_schema, call.input);
		if (problem) return finish('invalid', { content: JSON.stringify({ INVALID_JSON: JSON.stringify(call.input), problem }), isError: true });

		let preview: ToolPreview | undefined;
		try {
			preview = await tool.prepare?.(input, { signal });
		} catch (error) {
			return finish('invalid', { content: errorMessage(error), isError: true });
		}

		let decision: Decision = 'auto';
		if (tool.risk !== 'read') {
			const policy = tool.risk === 'debug' ? 'ask' : this.#o.approvals[tool.risk];
			if (!tool.alwaysAsk && this.#allowedForChat.has(tool.name)) decision = 'allowedForChat';
			else if (!tool.alwaysAsk && policy === 'allow') decision = 'policy';
			else {
				let answer: ApprovalAnswer;
				try {
					answer = await this.#o.approve({ id: call.id, tool: tool.name, label, risk: tool.risk, input, preview, canAllowForChat: !tool.alwaysAsk });
				} catch {
					answer = { decision: 'deny' };
				}
				if (signal.aborted) return finish('cancelled', { content: 'Cancelled by the user before it ran.', isError: true });
				if (answer.decision === 'deny') {
					const why = answer.message?.trim() ? ` They said: ${answer.message.trim()}` : '';
					return finish('denied', { content: `The user denied this ${tool.name} call.${why}`, isError: true });
				}
				if (answer.decision === 'allowForChat') this.#allowedForChat.add(tool.name);
				decision = answer.decision === 'allowForChat' ? 'allowedForChat' : 'allowed';
			}
		}

		try {
			return finish(decision, await tool.run(input, { signal, preview }));
		} catch (error) {
			if (signal.aborted) return finish('cancelled', { content: 'Cancelled by the user while it ran.', isError: true });
			return finish(decision, { content: errorMessage(error), isError: true });
		}
	}

	#reportUsage(message: Message): void {
		const u = message.usage;
		const usage: UsageSummary = {
			input: u.input_tokens ?? 0,
			output: u.output_tokens ?? 0,
			cacheRead: u.cache_read_input_tokens ?? 0,
			cacheWrite: u.cache_creation_input_tokens ?? 0,
		};
		this.#emit({ type: 'usage', model: message.model, usage });
		this.#o.audit?.({ time: new Date().toISOString(), chat: this.#o.chatId ?? '', kind: 'request', model: message.model, usage, stopReason: message.stop_reason });
	}

	#emit(event: AgentEvent): void {
		try {
			this.#o.onEvent(event);
		} catch {
			// A broken listener must not break the loop.
		}
	}
}

function safeLabel(tool: AgentTool, input: Record<string, unknown>): string {
	try {
		return tool.label(input);
	} catch {
		return tool.name;
	}
}

function capOutput(text: string): string {
	if (text.length <= MAX_TOOL_OUTPUT) return text;
	return `${text.slice(0, MAX_TOOL_OUTPUT)}\n\n[Output cut at ${MAX_TOOL_OUTPUT.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters. Ask for less: a line range, a narrower query.]`;
}

function summarize(text: string): string {
	const line = text.trim().split(/\r?\n/, 1)[0] ?? '';
	return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

function refusalNotice(message: Message): string {
	const details = (message as { stop_details?: { category?: string | null; explanation?: string | null } | null }).stop_details;
	const why = details?.explanation ? ` ${details.explanation}` : '';
	return `Claude declined to continue this request.${why}`;
}

export function errorKind(error: unknown): ErrorKind {
	if (error instanceof Anthropic.AuthenticationError) return 'auth';
	if (error instanceof Anthropic.PermissionDeniedError) return 'permission';
	if (error instanceof Anthropic.RateLimitError) return 'rateLimit';
	if (error instanceof Anthropic.InternalServerError) return 'overloaded';
	if (error instanceof Anthropic.APIConnectionError) return 'connection';
	if (error instanceof Anthropic.BadRequestError) return 'badRequest';
	return 'other';
}

export function errorMessage(error: unknown): string {
	if (error instanceof Anthropic.APIError) {
		const body = error.error as { error?: { message?: string } } | undefined;
		return body?.error?.message ?? error.message;
	}
	return error instanceof Error ? error.message : String(error);
}
