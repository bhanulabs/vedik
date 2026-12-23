export interface RegisterValue {
	/** Always `\n` line breaks. Linewise values end with `\n`. */
	readonly text: string;
	readonly linewise: boolean;
}

/**
 * Vim registers: unnamed (`"`), yank (`0`), numbered deletes (`1`–`9`), small delete (`-`),
 * named (`a`–`z`, uppercase appends), black hole (`_`) and clipboard (`+`, `*`).
 * Shared by every editor in a window.
 */
export class Registers {
	readonly #values = new Map<string, RegisterValue>();

	get(name = '"'): RegisterValue | undefined {
		return this.#values.get(name.toLowerCase());
	}

	/** Store a yank or delete. Returns the value written (after appends). */
	store(name: string | undefined, value: RegisterValue, kind: 'yank' | 'delete'): RegisterValue | undefined {
		if (name === '_') {
			return undefined;
		}
		let stored = value;
		if (name && /^[A-Z]$/.test(name)) {
			const prev = this.#values.get(name.toLowerCase());
			if (prev) {
				const linewise = prev.linewise || value.linewise;
				const prevText = linewise && !prev.text.endsWith('\n') ? prev.text + '\n' : prev.text;
				const text = linewise && !value.text.endsWith('\n') ? value.text + '\n' : value.text;
				stored = { text: prevText + text, linewise };
			}
		}
		if (name && name !== '"') {
			this.#values.set(name.toLowerCase(), stored);
		} else if (kind === 'yank') {
			this.#values.set('0', stored);
		} else if (stored.linewise || stored.text.includes('\n')) {
			for (let i = 9; i > 1; i--) {
				const prev = this.#values.get(String(i - 1));
				if (prev) {
					this.#values.set(String(i), prev);
				}
			}
			this.#values.set('1', stored);
		} else {
			this.#values.set('-', stored);
		}
		this.#values.set('"', stored);
		return stored;
	}

	set(name: string, value: RegisterValue): void {
		this.#values.set(name.toLowerCase(), value);
	}
}
