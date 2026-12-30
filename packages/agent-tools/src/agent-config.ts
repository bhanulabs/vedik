// Adding Vedik's MCP server to the agents' own settings: Claude Code's `~/.claude.json`
// (`mcpServers`, user scope) and Codex's `~/.codex/config.toml` (`[mcp_servers.<name>]`). Pure text
// in, text out: each upsert returns undefined when the file already says the same thing, so Vedik
// only writes when something changed, and everything else in the file stays as it was.
import { join } from 'node:path';

export type AgentId = 'claude-code' | 'codex';

export const AGENTS: Readonly<Record<AgentId, { readonly name: string; readonly extension: string }>> = {
	'claude-code': { name: 'Claude Code', extension: 'anthropic.claude-code' },
	codex: { name: 'Codex', extension: 'openai.chatgpt' },
};

export interface McpServerEntry {
	readonly command: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Where Claude Code keeps user-scope MCP servers (it honors CLAUDE_CONFIG_DIR). */
export const claudeConfigFile = (env: Env, home: string) => join(env['CLAUDE_CONFIG_DIR'] || home, '.claude.json');

/** Where Codex keeps its settings (it honors CODEX_HOME). */
export const codexConfigFile = (env: Env, home: string) => join(env['CODEX_HOME'] || join(home, '.codex'), 'config.toml');

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function indentOf(text: string): string | number {
	const m = /\n([ \t]+)"/.exec(text);
	return m ? (m[1]!.startsWith('\t') ? '\t' : m[1]!.length) : 2;
}

function parseClaude(text: string | undefined): Record<string, unknown> {
	if (text === undefined || text.trim() === '') return {};
	const value: unknown = JSON.parse(text); // a broken file is left alone: the caller reports it
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not a JSON object');
	return value as Record<string, unknown>;
}

export function upsertClaudeConfig(text: string | undefined, name: string, entry: McpServerEntry): string | undefined {
	const config = parseClaude(text);
	const servers = (typeof config['mcpServers'] === 'object' && config['mcpServers'] !== null ? config['mcpServers'] : {}) as Record<string, unknown>;
	const wanted = { type: 'stdio', command: entry.command, args: [...entry.args], env: { ...entry.env } };
	if (sameJson(servers[name], wanted)) return undefined;
	config['mcpServers'] = { ...servers, [name]: wanted };
	return JSON.stringify(config, null, text ? indentOf(text) : 2) + '\n';
}

export function removeFromClaudeConfig(text: string | undefined, name: string): string | undefined {
	const config = parseClaude(text);
	const servers = config['mcpServers'] as Record<string, unknown> | undefined;
	if (!servers || typeof servers !== 'object' || !(name in servers)) return undefined;
	const { [name]: _removed, ...rest } = servers;
	config['mcpServers'] = rest;
	return JSON.stringify(config, null, text ? indentOf(text) : 2) + '\n';
}

/** A TOML basic string. JSON's escapes (\\, \", \n, \uXXXX...) are all valid TOML. */
const tomlString = (s: string) => JSON.stringify(s);

function codexSection(name: string, entry: McpServerEntry, eol: string): string {
	const env = Object.entries(entry.env).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ');
	return [
		`[mcp_servers.${name}]`,
		'# Added by Vedik: its project index, for Codex. Vedik: Disconnect AI Agents removes it.',
		`command = ${tomlString(entry.command)}`,
		`args = [${entry.args.map(tomlString).join(', ')}]`,
		`env = { ${env} }`,
	].join(eol) + eol;
}

/** The lines of `[mcp_servers.<name>]` and its sub-tables (`[mcp_servers.<name>.env]`): [start, end). */
function codexRange(lines: readonly string[], name: string): [number, number] | undefined {
	const key = `(?:${name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}|"${name}")`;
	const ours = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${key}\\s*(\\.[^\\]]+)?\\]\\s*(#.*)?$`);
	const isHeader = (l: string) => /^\s*\[/.test(l);
	const start = lines.findIndex((l) => ours.test(l));
	if (start < 0) return undefined;
	let end = start + 1;
	while (end < lines.length && !(isHeader(lines[end]!) && !ours.test(lines[end]!))) end++;
	// Blank lines and comments just before the next table belong to it.
	if (end < lines.length) while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1]!)) end--;
	return [start, end];
}

export function upsertCodexConfig(text: string | undefined, name: string, entry: McpServerEntry): string | undefined {
	const source = text ?? '';
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	const section = codexSection(name, entry, eol);
	const lines = source.split(/\r?\n/);
	const range = codexRange(lines, name);
	if (!range) {
		if (source.trim() === '') return section;
		return source.replace(/(\r?\n)*$/, '') + eol + eol + section;
	}
	const current = lines.slice(range[0], range[1]).join(eol).replace(/(\r?\n)*$/, '') + eol;
	if (current === section) return undefined;
	const after = lines.slice(range[1]);
	const result = [...lines.slice(0, range[0]), ...section.replace(/(\r?\n)$/, '').split(eol), ...after].join(eol);
	return result.endsWith(eol) ? result : result + eol;
}

export function removeFromCodexConfig(text: string | undefined, name: string): string | undefined {
	if (text === undefined) return undefined;
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const range = codexRange(lines, name);
	if (!range) return undefined;
	const before = lines.slice(0, range[0]);
	while (before.length > 0 && before[before.length - 1]!.trim() === '') before.pop();
	const after = lines.slice(range[1]);
	while (after.length > 0 && after[0]!.trim() === '') after.shift();
	const joined = [...before, ...(before.length > 0 && after.length > 0 ? [''] : []), ...after].join(eol);
	return joined === '' ? '' : joined.replace(/(\r?\n)*$/, '') + eol;
}
