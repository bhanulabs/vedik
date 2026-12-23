import { describe, expect, it, vi } from 'vitest';
import {
	CommandAlreadyRegisteredError,
	DefaultCommandRegistry,
	DefaultEventBus,
	UnknownCommandError,
} from '../src/index.js';

describe('DefaultCommandRegistry', () => {
	it('executes a command with args and returns its result', async () => {
		const registry = new DefaultCommandRegistry();
		registry.register<{ a: number; b: number }, number>({
			id: 'math.add',
			title: 'Add',
			execute: (_ctx, { a, b }) => a + b,
		});
		await expect(registry.execute('math.add', { a: 2, b: 3 })).resolves.toBe(5);
	});

	it('passes the source to the command', async () => {
		const registry = new DefaultCommandRegistry();
		const seen: string[] = [];
		registry.register({ id: 'file.save', title: 'Save', execute: (ctx) => void seen.push(ctx.source) });
		await registry.execute('file.save', undefined, { source: 'keyboard' });
		await registry.execute('file.save', undefined, { source: 'agent' });
		await registry.execute('file.save');
		expect(seen).toEqual(['keyboard', 'agent', 'api']);
	});

	it('rejects duplicate ids and invalid ids', () => {
		const registry = new DefaultCommandRegistry();
		registry.register({ id: 'file.save', title: 'Save', execute: () => {} });
		expect(() => registry.register({ id: 'file.save', title: 'Save', execute: () => {} })).toThrow(
			CommandAlreadyRegisteredError,
		);
		expect(() => registry.register({ id: 'save', title: 'x', execute: () => {} })).toThrow(/dotted/);
		expect(() => registry.register({ id: 'file save', title: 'x', execute: () => {} })).toThrow();
	});

	it('throws for unknown commands', async () => {
		await expect(new DefaultCommandRegistry().execute('nope.nope')).rejects.toBeInstanceOf(UnknownCommandError);
	});

	it('dispose removes only its own registration', async () => {
		const registry = new DefaultCommandRegistry();
		const first = registry.register({ id: 'a.b', title: '1', execute: () => 1 });
		first.dispose();
		registry.register({ id: 'a.b', title: '2', execute: () => 2 });
		first.dispose(); // stale dispose must not remove the new one
		await expect(registry.execute('a.b')).resolves.toBe(2);
	});

	it('honours an already-aborted signal', async () => {
		const registry = new DefaultCommandRegistry();
		const run = vi.fn();
		registry.register({ id: 'a.b', title: 'x', execute: run });
		const controller = new AbortController();
		controller.abort();
		await expect(registry.execute('a.b', undefined, { signal: controller.signal })).rejects.toThrow();
		expect(run).not.toHaveBeenCalled();
	});

	it('lists commands sorted by id', () => {
		const registry = new DefaultCommandRegistry();
		registry.register({ id: 'z.z', title: 'Z', category: 'Test', execute: () => {} });
		registry.register({ id: 'a.a', title: 'A', execute: () => {} });
		expect(registry.list()).toEqual([
			{ id: 'a.a', title: 'A' },
			{ id: 'z.z', title: 'Z', category: 'Test' },
		]);
	});

	it('emits executed and failed events', async () => {
		const bus = new DefaultEventBus();
		const executed = vi.fn();
		const failed = vi.fn();
		bus.on('command.executed', executed);
		bus.on('command.failed', failed);
		const registry = new DefaultCommandRegistry(bus);
		registry.register({ id: 'ok.run', title: 'ok', execute: () => {} });
		registry.register({
			id: 'bad.run',
			title: 'bad',
			execute: () => {
				throw new Error('boom');
			},
		});

		await registry.execute('ok.run', undefined, { source: 'palette' });
		await expect(registry.execute('bad.run')).rejects.toThrow('boom');

		expect(executed).toHaveBeenCalledWith(expect.objectContaining({ id: 'ok.run', source: 'palette' }));
		expect(failed).toHaveBeenCalledWith(expect.objectContaining({ id: 'bad.run', source: 'api' }));
	});
});
