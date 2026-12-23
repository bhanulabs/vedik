import { describe, expect, it } from 'vitest';
import { HookRegistry, HookTimeoutError, UnknownHookError } from '../src/index.js';

function setup() {
	const hooks = new HookRegistry();
	hooks.define({ name: 'beforeFileSave', cancellable: true, timeoutMs: 50 });
	hooks.define({ name: 'afterFileSave', cancellable: false, timeoutMs: 50 });
	return hooks;
}

describe('HookRegistry', () => {
	it('runs handlers by priority, then registration order', async () => {
		const hooks = setup();
		const order: string[] = [];
		hooks.register('afterFileSave', () => void order.push('b0'));
		hooks.register('afterFileSave', () => void order.push('a-10'), { priority: -10 });
		hooks.register('afterFileSave', () => void order.push('c0'));
		hooks.register('afterFileSave', () => void order.push('d5'), { priority: 5 });
		await hooks.run('afterFileSave', {});
		expect(order).toEqual(['a-10', 'b0', 'c0', 'd5']);
	});

	it('isolates errors: later handlers still run, errors are reported with owner', async () => {
		const hooks = setup();
		let ran = false;
		hooks.register(
			'afterFileSave',
			() => {
				throw new Error('bad config');
			},
			{ owner: 'config.ts' },
		);
		hooks.register('afterFileSave', () => {
			ran = true;
		});
		const result = await hooks.run('afterFileSave', {});
		expect(ran).toBe(true);
		expect(result.cancelled).toBe(false);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatchObject({ owner: 'config.ts', timedOut: false });
	});

	it('a cancellable hook can stop the operation and later handlers', async () => {
		const hooks = setup();
		let laterRan = false;
		hooks.register('beforeFileSave', (_p, ctx) => ctx.cancel?.('lint failed'));
		hooks.register('beforeFileSave', () => {
			laterRan = true;
		});
		const result = await hooks.run('beforeFileSave', {});
		expect(result).toMatchObject({ cancelled: true, cancelReason: 'lint failed' });
		expect(laterRan).toBe(false);
	});

	it('non-cancellable hooks do not offer cancel', async () => {
		const hooks = setup();
		let cancel: unknown = 'unset';
		hooks.register('afterFileSave', (_p, ctx) => {
			cancel = ctx.cancel;
		});
		const result = await hooks.run('afterFileSave', {});
		expect(cancel).toBeUndefined();
		expect(result.cancelled).toBe(false);
	});

	it('a failing hook does not cancel a save unless it asks to', async () => {
		const hooks = setup();
		hooks.register('beforeFileSave', () => {
			throw new Error('oops');
		});
		const result = await hooks.run('beforeFileSave', {});
		expect(result.cancelled).toBe(false);
		expect(result.errors).toHaveLength(1);
	});

	it('times out slow handlers, aborts their signal, and continues', async () => {
		const hooks = setup();
		let aborted = false;
		let nextRan = false;
		hooks.register('beforeFileSave', (_p, ctx) => {
			ctx.signal.addEventListener('abort', () => (aborted = true));
			return new Promise((resolve) =>
				setTimeout(() => {
					ctx.cancel?.('too late'); // must be ignored after timeout
					resolve();
				}, 200),
			);
		});
		hooks.register('beforeFileSave', () => {
			nextRan = true;
		});
		const result = await hooks.run('beforeFileSave', {});
		expect(aborted).toBe(true);
		expect(nextRan).toBe(true);
		expect(result.errors[0]?.timedOut).toBe(true);
		expect(result.errors[0]?.error).toBeInstanceOf(HookTimeoutError);
		await new Promise((r) => setTimeout(r, 250));
		expect(result.cancelled).toBe(false);
	});

	it('does not re-enter a hook from within its own handler', async () => {
		const hooks = setup();
		let calls = 0;
		let nested: Awaited<ReturnType<HookRegistry['run']>> | undefined;
		hooks.register('afterFileSave', async () => {
			calls++;
			nested = await hooks.run('afterFileSave', {});
		});
		const result = await hooks.run('afterFileSave', {});
		expect(calls).toBe(1);
		expect(nested?.reentrant).toBe(true);
		expect(result.reentrant).toBe(false);
	});

	it('allows concurrent, independent runs of the same hook', async () => {
		const hooks = setup();
		let calls = 0;
		hooks.register('afterFileSave', async () => {
			calls++;
			await new Promise((r) => setTimeout(r, 5));
		});
		const results = await Promise.all([hooks.run('afterFileSave', {}), hooks.run('afterFileSave', {})]);
		expect(calls).toBe(2);
		expect(results.every((r) => !r.reentrant)).toBe(true);
	});

	it('requires hooks to be defined, with a consistent contract', () => {
		const hooks = setup();
		expect(() => hooks.register('nope', () => {})).toThrow(UnknownHookError);
		expect(() => hooks.define({ name: 'beforeFileSave', cancellable: false, timeoutMs: 50 })).toThrow();
	});
});
