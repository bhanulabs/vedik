import type {
	CommandDefinition,
	CommandInfo,
	CommandRegistry,
	Disposable,
	EventBus,
	ExecuteOptions,
} from '@vanta/editor-api';

const COMMAND_ID = /^[A-Za-z][\w-]*(\.[\w-]+)+$/;

export class UnknownCommandError extends Error {
	constructor(readonly commandId: string) {
		super(`Unknown command: ${commandId}`);
		this.name = 'UnknownCommandError';
	}
}

export class CommandAlreadyRegisteredError extends Error {
	constructor(readonly commandId: string) {
		super(`Command already registered: ${commandId}`);
		this.name = 'CommandAlreadyRegisteredError';
	}
}

/**
 * The single source of truth for editor actions. Keyboard, palette, menus, config,
 * plugins and AI agents all call `execute`; nothing implements an action twice.
 */
export class DefaultCommandRegistry implements CommandRegistry {
	readonly #commands = new Map<string, CommandDefinition<any, any>>();

	constructor(private readonly events?: EventBus) {}

	register<TArgs = void, TResult = void>(command: CommandDefinition<TArgs, TResult>): Disposable {
		if (!COMMAND_ID.test(command.id)) {
			throw new Error(`Invalid command id "${command.id}": use a dotted id such as "file.save"`);
		}
		if (this.#commands.has(command.id)) {
			throw new CommandAlreadyRegisteredError(command.id);
		}
		this.#commands.set(command.id, command);
		return {
			dispose: () => {
				// Only remove our own registration, not a later re-registration under the same id.
				if (this.#commands.get(command.id) === command) {
					this.#commands.delete(command.id);
				}
			},
		};
	}

	has(id: string): boolean {
		return this.#commands.has(id);
	}

	list(): readonly CommandInfo[] {
		return [...this.#commands.values()]
			.map(({ id, title, description, category }) => ({
				id,
				title,
				...(description !== undefined ? { description } : {}),
				...(category !== undefined ? { category } : {}),
			}))
			.sort((a, b) => a.id.localeCompare(b.id));
	}

	async execute<TResult = unknown>(id: string, args?: unknown, options: ExecuteOptions = {}): Promise<TResult> {
		const command = this.#commands.get(id);
		if (!command) {
			throw new UnknownCommandError(id);
		}
		const source = options.source ?? 'api';
		const signal = options.signal ?? new AbortController().signal;
		signal.throwIfAborted();

		const started = performance.now();
		try {
			const result = (await command.execute({ source, signal }, args)) as TResult;
			void this.events?.emit('command.executed', { id, source, durationMs: performance.now() - started });
			return result;
		} catch (error) {
			void this.events?.emit('command.failed', { id, source, error });
			throw error;
		}
	}
}
