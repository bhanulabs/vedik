export interface Repository {
	load(page: number): Promise<string[]>;
}
