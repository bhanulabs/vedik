import type { ObjectSchema } from './schema.js';

/** How much a tool can change. Reads run without asking; the rest follow the approval policy. */
export type ToolRisk = 'read' | 'edit' | 'run' | 'debug';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** What happens to calls of each risk: ask the user, or allow without asking. Reads are always allowed. */
export interface ApprovalPolicy {
	readonly edit: 'ask' | 'allow';
	readonly run: 'ask' | 'allow';
	/** Debugger evaluation always asks; there is no setting for it. */
}

export const DEFAULT_APPROVALS: ApprovalPolicy = { edit: 'ask', run: 'ask' };

/** What the user sees before approving: a diff, or the command to run. */
export type ToolPreview =
	| { readonly kind: 'diff'; readonly path: string; readonly relativePath: string; readonly before: string; readonly after: string; readonly isNew: boolean; readonly added: number; readonly removed: number }
	| { readonly kind: 'command'; readonly text: string; readonly cwd?: string };

export interface ToolContext {
	readonly signal: AbortSignal;
	/** The preview the user approved, when the tool made one. */
	readonly preview?: ToolPreview | undefined;
}

export type ToolOutput = string | { readonly content: string; readonly isError: boolean };

export interface AgentTool<I = Record<string, unknown>> {
	readonly name: string;
	readonly description: string;
	readonly input_schema: ObjectSchema;
	readonly risk: ToolRisk;
	/** Ask every time, whatever the policy or an earlier "allow for this chat". */
	readonly alwaysAsk?: boolean;
	/** One line for the chat and the audit log. */
	label(input: I): string;
	/** Runs before approval and makes what the user is shown. Throwing ends the call with that error, without asking. */
	prepare?(input: I, ctx: ToolContext): Promise<ToolPreview | undefined>;
	run(input: I, ctx: ToolContext): Promise<ToolOutput>;
}

/** Typed definition, stored untyped in a tool list (inputs are validated against the schema first). */
export function defineTool<I>(tool: AgentTool<I>): AgentTool {
	return tool as unknown as AgentTool;
}

export interface ApprovalRequest {
	readonly id: string;
	readonly tool: string;
	readonly label: string;
	readonly risk: ToolRisk;
	readonly input: Record<string, unknown>;
	readonly preview: ToolPreview | undefined;
	/** False for calls that ask every time (debugger evaluation). */
	readonly canAllowForChat: boolean;
}

export interface ApprovalAnswer {
	readonly decision: 'allow' | 'allowForChat' | 'deny';
	/** Said to Claude with a denial: what to do instead. */
	readonly message?: string;
}

export type Decision = 'auto' | 'policy' | 'allowed' | 'allowedForChat' | 'denied' | 'invalid' | 'cancelled' | 'unknown';

export interface UsageSummary {
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
}

export type AgentEvent =
	| { readonly type: 'request'; readonly n: number }
	| { readonly type: 'text'; readonly delta: string }
	| { readonly type: 'thinking'; readonly text: string }
	| { readonly type: 'toolStart'; readonly id: string; readonly name: string; readonly label: string; readonly risk: ToolRisk; readonly input: Record<string, unknown> }
	| { readonly type: 'toolEnd'; readonly id: string; readonly ok: boolean; readonly decision: Decision; readonly summary: string; readonly ms: number }
	| { readonly type: 'usage'; readonly model: string; readonly usage: UsageSummary }
	| { readonly type: 'fallback'; readonly from: string; readonly to: string }
	| { readonly type: 'notice'; readonly message: string }
	| { readonly type: 'error'; readonly kind: ErrorKind; readonly message: string };

export type ErrorKind = 'auth' | 'permission' | 'rateLimit' | 'overloaded' | 'connection' | 'badRequest' | 'other';

export type TurnOutcome = 'end' | 'cancelled' | 'refused' | 'truncated' | 'limit' | 'error';

export interface AuditEntry {
	readonly time: string;
	readonly chat: string;
	readonly kind: 'tool' | 'request';
	readonly tool?: string;
	readonly risk?: ToolRisk;
	readonly input?: unknown;
	readonly decision?: Decision;
	readonly ok?: boolean;
	readonly ms?: number;
	readonly result?: string;
	readonly model?: string;
	readonly usage?: UsageSummary;
	readonly stopReason?: string | null;
}
