import { VimEngine, type EngineInput, type EngineOutput, type VimEngineOptions } from '../src/index.js';

/** Split `ciwfoo<Esc>` into keys: `<…>` tokens or single characters. */
export function tokenize(keys: string): string[] {
	return keys.match(/<[A-Za-z][^<>]*>|./gsu) ?? [];
}

export interface Session {
	engine: VimEngine;
	text: string;
	anchor: number;
	active: number;
	last: EngineOutput | undefined;
	outputs: EngineOutput[];
	extra: Partial<EngineInput>;
	keys(keys: string): Session;
	/** Buffer with `|` at the caret. */
	readonly view: string;
}

/** `start` marks the cursor with `|`. */
export function session(start: string, options: VimEngineOptions = {}, extra: Partial<EngineInput> = {}): Session {
	const cursor = start.indexOf('|');
	if (cursor === -1) {
		throw new Error('buffer needs a | cursor');
	}
	const s: Session = {
		engine: new VimEngine(options),
		text: start.slice(0, cursor) + start.slice(cursor + 1),
		anchor: cursor,
		active: cursor,
		last: undefined,
		outputs: [],
		extra,
		keys(keys: string) {
			for (const key of tokenize(keys)) {
				const out = this.engine.handleKey(key, {
					...this.extra,
					text: this.text,
					selections: [{ anchor: this.anchor, active: this.active }],
				});
				if (out.edit) {
					this.text = this.text.slice(0, out.edit.start) + out.edit.text + this.text.slice(out.edit.end);
				}
				const sel = out.selections[0]!;
				this.anchor = sel.anchor;
				this.active = sel.active;
				this.last = out;
				this.outputs.push(out);
			}
			return this;
		},
		get view() {
			return this.text.slice(0, this.active) + '|' + this.text.slice(this.active);
		},
	};
	return s;
}

export function vim(start: string, keys: string, options?: VimEngineOptions, extra?: Partial<EngineInput>): string {
	return session(start, options, extra).keys(keys).view;
}
