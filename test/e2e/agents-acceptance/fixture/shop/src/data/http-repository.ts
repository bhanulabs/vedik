import { Repository } from './repository';

export class HttpRepository implements Repository {
	async load(page: number): Promise<string[]> {
		const response = await fetch(`/items?page=${page}`);
		return response.json();
	}
}
