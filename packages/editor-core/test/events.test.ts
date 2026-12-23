import { describe, expect, it, vi } from 'vitest';
import { DefaultEventBus } from '../src/index.js';

interface TestEvents {
	'file.saved': { path: string };
	'other.event': number;
}

describe('DefaultEventBus', () => {
	it('delivers payloads to subscribers of that event only', async () => {
		const bus = new DefaultEventBus<TestEvents>();
		const saved = vi.fn();
		const other = vi.fn();
		bus.on('file.saved', saved);
		bus.on('other.event', other);
		await bus.emit('file.saved', { path: 'a.dart' });
		expect(saved).toHaveBeenCalledWith({ path: 'a.dart' });
		expect(other).not.toHaveBeenCalled();
	});

	it('isolates failing handlers and reports them to the error sink', async () => {
		const errors: unknown[] = [];
		const bus = new DefaultEventBus<TestEvents>((_name, error) => errors.push(error));
		const good = vi.fn();
		bus.on('other.event', () => {
			throw new Error('sync fail');
		});
		bus.on('other.event', async () => {
			throw new Error('async fail');
		});
		bus.on('other.event', good);
		await expect(bus.emit('other.event', 1)).resolves.toBeUndefined();
		expect(good).toHaveBeenCalledWith(1);
		expect(errors).toHaveLength(2);
	});

	it('once fires a single time', async () => {
		const bus = new DefaultEventBus<TestEvents>();
		const handler = vi.fn();
		bus.once('other.event', handler);
		await bus.emit('other.event', 1);
		await bus.emit('other.event', 2);
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('dispose unsubscribes, and the same function can be subscribed twice independently', async () => {
		const bus = new DefaultEventBus<TestEvents>();
		const handler = vi.fn();
		const a = bus.on('other.event', handler);
		bus.on('other.event', handler);
		a.dispose();
		await bus.emit('other.event', 1);
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('subscribing during dispatch does not affect the current emit', async () => {
		const bus = new DefaultEventBus<TestEvents>();
		const late = vi.fn();
		bus.on('other.event', () => void bus.on('other.event', late));
		await bus.emit('other.event', 1);
		expect(late).not.toHaveBeenCalled();
		await bus.emit('other.event', 2);
		expect(late).toHaveBeenCalledWith(2);
	});
});
