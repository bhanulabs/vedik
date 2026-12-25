import { Repository } from '../data/repository';

export class ListPage {
	constructor(private readonly repo: Repository) {}

	async render(): Promise<string> {
		const items = await this.repo.load(1);
		return items.join('\n');
	}
}
