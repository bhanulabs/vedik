import { describe, expect, it } from 'vitest';
import { resolveLeader } from '../src/index.js';

describe('resolveLeader', () => {
	it('defaults to space', () => {
		expect(resolveLeader({})).toEqual({ leader: 'space', source: 'default', invalid: [] });
	});

	it('uses the setting, normalized', () => {
		expect(resolveLeader({ settings: 'SPC' })).toEqual({ leader: 'space', source: 'settings', invalid: [] });
		expect(resolveLeader({ settings: ' , ' })).toEqual({ leader: ',', source: 'settings', invalid: [] });
	});

	it('lets config.ts win over the setting', () => {
		expect(resolveLeader({ settings: ',', config: 'ctrl+space' })).toEqual({ leader: 'ctrl+space', source: 'config', invalid: [] });
	});

	it('skips an invalid layer and says why', () => {
		const resolved = resolveLeader({ settings: ',', config: 'hyper+x' });
		expect(resolved.leader).toBe(',');
		expect(resolved.source).toBe('settings');
		expect(resolved.invalid).toEqual([{ source: 'config', message: expect.stringContaining('hyper') }]);
	});

	it('ignores blank values', () => {
		expect(resolveLeader({ settings: '  ', config: '' }).source).toBe('default');
	});
});
