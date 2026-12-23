import { describe, expect, it } from 'vitest';
import { fuzzyMatch, fuzzyMatchPath, initialsOf } from '../src/index.js';

function rank(query: string, targets: string[]): string[] {
	return targets
		.map((t) => ({ t, m: fuzzyMatch(query, t) }))
		.filter((x) => x.m)
		.sort((a, b) => b.m!.score - a.m!.score)
		.map((x) => x.t);
}

describe('fuzzyMatch', () => {
	it('matches subsequences case-insensitively and rejects non-matches', () => {
		expect(fuzzyMatch('usrrep', 'UserRepository')).toBeDefined();
		expect(fuzzyMatch('xyz', 'UserRepository')).toBeUndefined();
		expect(fuzzyMatch('', 'a')).toEqual({ score: 0, matches: [] });
	});

	it('prefers camelCase humps and word starts', () => {
		expect(fuzzyMatch('uR', 'UserRepository')!.matches).toEqual([0, 4]);
		expect(rank('ur', ['futuristic', 'UserRepository', 'userRole'])[0]).not.toBe('futuristic');
		expect(rank('fu', ['refuse', 'fetchUser', 'fuse'])).toEqual(['fuse', 'fetchUser', 'refuse']);
	});

	it('ranks exact and prefix matches first, then shorter names', () => {
		expect(rank('user', ['UserRepository', 'User', 'superuser', 'Users'])).toEqual(['User', 'Users', 'UserRepository', 'superuser']);
	});

	it('handles snake_case', () => {
		expect(fuzzyMatch('fubi', 'fetch_user_by_id')!.matches).toEqual([0, 6, 11, 14]);
	});
});

describe('fuzzyMatchPath', () => {
	it('weights the file name over the directory', () => {
		const a = fuzzyMatchPath('repo', 'lib/repository/user.dart')!;
		const b = fuzzyMatchPath('repo', 'lib/data/repo.dart')!;
		expect(b.score).toBeGreaterThan(a.score);
	});

	it('matches across directories when the query has a slash', () => {
		expect(fuzzyMatchPath('data/user', 'lib/data/user_repository.dart')).toBeDefined();
		expect(fuzzyMatchPath('data/user', 'lib/ui/user_screen.dart')).toBeUndefined();
	});

	it('returns indices into the full relative path', () => {
		const m = fuzzyMatchPath('main', 'lib/main.dart')!;
		expect(m.matches).toEqual([4, 5, 6, 7]);
	});
});

describe('initialsOf', () => {
	it('splits camelCase, PascalCase, snake_case and acronyms', () => {
		expect(initialsOf('UserRepository')).toBe('ur');
		expect(initialsOf('fetch_user_by_id')).toBe('fubi');
		expect(initialsOf('HTTPClient')).toBe('hc');
		expect(initialsOf('userProvider')).toBe('up');
		expect(initialsOf('MAX_SIZE')).toBe('ms');
	});
});
