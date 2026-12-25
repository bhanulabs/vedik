import { HttpRepository } from './http-repository';

export class CachedRepository extends HttpRepository {
	private cache = new Map<number, string[]>();

	async load(page: number): Promise<string[]> {
		const hit = this.cache.get(page);
		if (hit) return hit;
		const items = await super.load(page);
		this.cache.set(page, items);
		return items;
	}
}
