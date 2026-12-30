import type { ObjectSchema } from './schema.js';

/** Reads run when an agent calls them; debugger evaluation asks the user in Vedik every time. */
export type ToolRisk = 'read' | 'debug';

export type ToolOutput = string | { readonly content: string; readonly isError: boolean };

export interface AgentTool<I = Record<string, unknown>> {
	readonly name: string;
	readonly description: string;
	readonly input_schema: ObjectSchema;
	readonly risk: ToolRisk;
	/** One line for Vedik's log of agent calls. */
	label(input: I): string;
	run(input: I): Promise<ToolOutput>;
}

/** Typed definition, stored untyped in a tool list (inputs are validated against the schema first). */
export function defineTool<I>(tool: AgentTool<I>): AgentTool {
	return tool as unknown as AgentTool;
}
