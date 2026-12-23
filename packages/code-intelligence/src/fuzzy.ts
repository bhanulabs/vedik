export interface FuzzyMatch {
	readonly score: number;
	/** Indices in the target of the matched characters. */
	readonly matches: number[];
}

const SEPARATORS = new Set(['/', '\\', '_', '-', '.', ' ', ':', '$']);

const BONUS_START = 10;
const BONUS_SEPARATOR = 8;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = 6;
const BONUS_CASE = 1;
const PENALTY_GAP = 2;

function isUpper(ch: string): boolean {
	return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

function isDigit(ch: string): boolean {
	return ch >= '0' && ch <= '9';
}

/** Bonus for a match at `j`: word starts score higher than mid-word characters. */
function positionBonus(target: string, j: number): number {
	if (j === 0) return BONUS_START;
	const prev = target[j - 1]!;
	const cur = target[j]!;
	if (SEPARATORS.has(prev)) return BONUS_SEPARATOR;
	if (isUpper(cur) && !isUpper(prev)) return BONUS_CAMEL;
	if (isDigit(cur) && !isDigit(prev)) return BONUS_CAMEL;
	return 0;
}

/** Cheap check before the full match: is `query` a case-insensitive subsequence of `target`? */
export function isSubsequence(queryLower: string, targetLower: string): boolean {
	let j = 0;
	for (let i = 0; i < queryLower.length; i++) {
		j = targetLower.indexOf(queryLower[i]!, j);
		if (j === -1) return false;
		j++;
	}
	return true;
}

/**
 * Best-scoring case-insensitive subsequence alignment of `query` in `target` (dynamic
 * programming). Rewards word starts, camelCase humps and consecutive runs; penalizes gaps.
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatch | undefined {
	const n = query.length;
	const m = target.length;
	if (n === 0) return { score: 0, matches: [] };
	if (n > m) return undefined;
	const ql = query.toLowerCase();
	const tl = target.toLowerCase();
	if (!isSubsequence(ql, tl)) return undefined;

	const NEG = -1e9;
	// score[i][j]: best score with query[i] matched at target[j]. from[i][j]: previous j (or -1).
	const score = new Float64Array(n * m).fill(NEG);
	const from = new Int32Array(n * m).fill(-1);
	for (let i = 0; i < n; i++) {
		let bestPrev = NEG;
		let bestPrevJ = -1;
		for (let j = i; j < m; j++) {
			// Track the best non-adjacent predecessor (query[i-1] at k < j-1).
			if (i > 0 && j - 2 >= 0) {
				const k = j - 2;
				const s = score[(i - 1) * m + k]!;
				if (s > bestPrev) {
					bestPrev = s;
					bestPrevJ = k;
				}
			}
			if (tl[j] !== ql[i]) continue;
			const base = 1 + positionBonus(target, j) + (target[j] === query[i] ? BONUS_CASE : 0);
			if (i === 0) {
				score[j] = base - Math.min(j, 10) * 0.5;
				continue;
			}
			let best = NEG;
			let bestFrom = -1;
			const adjacent = score[(i - 1) * m + j - 1]!;
			if (adjacent > NEG) {
				best = adjacent + BONUS_CONSECUTIVE;
				bestFrom = j - 1;
			}
			if (bestPrev > NEG && bestPrev - PENALTY_GAP > best) {
				best = bestPrev - PENALTY_GAP;
				bestFrom = bestPrevJ;
			}
			if (best > NEG) {
				score[i * m + j] = base + best;
				from[i * m + j] = bestFrom;
			}
		}
	}
	let bestScore = NEG;
	let end = -1;
	for (let j = n - 1; j < m; j++) {
		const s = score[(n - 1) * m + j]!;
		if (s > bestScore) {
			bestScore = s;
			end = j;
		}
	}
	if (end < 0) return undefined;
	const matches: number[] = new Array(n);
	for (let i = n - 1, j = end; i >= 0; i--) {
		matches[i] = j;
		j = from[i * m + j]!;
	}
	// Prefer exact and prefix matches, then shorter targets.
	if (tl === ql) bestScore += 20;
	else if (tl.startsWith(ql)) bestScore += 8;
	bestScore -= m * 0.05;
	return { score: bestScore, matches };
}

/**
 * Score a path: the file name counts most; a query containing `/` or `\` matches the whole
 * relative path.
 */
export function fuzzyMatchPath(query: string, relativePath: string): FuzzyMatch | undefined {
	const q = query.replace(/\\/g, '/');
	const path = relativePath.replace(/\\/g, '/');
	const slash = path.lastIndexOf('/');
	if (!q.includes('/')) {
		const name = path.slice(slash + 1);
		const onName = fuzzyMatch(q, name);
		if (onName) {
			return { score: onName.score + 10, matches: onName.matches.map((i) => i + slash + 1) };
		}
	}
	const onPath = fuzzyMatch(q, path);
	return onPath ? { score: onPath.score - 5, matches: onPath.matches } : undefined;
}
