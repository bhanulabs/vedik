// The subset of JSON Schema Vedik's tools use, and a validator for it. Tool inputs are checked
// before a tool runs: with eager input streaming the API no longer validates them.

export type JsonSchema = ObjectSchema | StringSchema | NumberSchema | BooleanSchema | ArraySchema;

export interface ObjectSchema {
	readonly type: 'object';
	readonly description?: string;
	readonly properties: Readonly<Record<string, JsonSchema>>;
	readonly required?: readonly string[];
	readonly additionalProperties?: false;
}
export interface StringSchema {
	readonly type: 'string';
	readonly description?: string;
	readonly enum?: readonly string[];
}
export interface NumberSchema {
	readonly type: 'integer' | 'number';
	readonly description?: string;
	readonly minimum?: number;
	readonly maximum?: number;
}
export interface BooleanSchema {
	readonly type: 'boolean';
	readonly description?: string;
}
export interface ArraySchema {
	readonly type: 'array';
	readonly description?: string;
	readonly items: JsonSchema;
	readonly minItems?: number;
	readonly maxItems?: number;
}

/** The first problem with `value`, or undefined when it matches. */
export function validate(schema: JsonSchema, value: unknown, at = 'input'): string | undefined {
	switch (schema.type) {
		case 'object': {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${at} must be an object`;
			const record = value as Record<string, unknown>;
			for (const key of schema.required ?? []) {
				if (record[key] === undefined) return `${at}.${key} is required`;
			}
			for (const [key, v] of Object.entries(record)) {
				const property = schema.properties[key];
				if (!property) {
					if (schema.additionalProperties === false) return `${at}.${key} is not a known field`;
					continue;
				}
				if (v === undefined || v === null) continue;
				const problem = validate(property, v, `${at}.${key}`);
				if (problem) return problem;
			}
			return undefined;
		}
		case 'string':
			if (typeof value !== 'string') return `${at} must be a string`;
			if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.join(', ')}`;
			return undefined;
		case 'integer':
		case 'number':
			if (typeof value !== 'number' || !Number.isFinite(value)) return `${at} must be a number`;
			if (schema.type === 'integer' && !Number.isInteger(value)) return `${at} must be a whole number`;
			if (schema.minimum !== undefined && value < schema.minimum) return `${at} must be at least ${schema.minimum}`;
			if (schema.maximum !== undefined && value > schema.maximum) return `${at} must be at most ${schema.maximum}`;
			return undefined;
		case 'boolean':
			return typeof value === 'boolean' ? undefined : `${at} must be true or false`;
		case 'array': {
			if (!Array.isArray(value)) return `${at} must be a list`;
			if (schema.minItems !== undefined && value.length < schema.minItems) return `${at} needs at least ${schema.minItems} item(s)`;
			if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} allows at most ${schema.maxItems} item(s)`;
			for (let i = 0; i < value.length; i++) {
				const problem = validate(schema.items, value[i], `${at}[${i}]`);
				if (problem) return problem;
			}
			return undefined;
		}
	}
}
