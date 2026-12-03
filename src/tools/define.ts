/**
 * Tool definitions: one schema per tool gives both the JSON Schema clients see and the TypeScript type of the
 * arguments its run() gets. call() forgives the usual slips (normalize), checks the rest (validate), then runs it.
 */
import type { CallContext } from "../core/context.ts";

import { KeepError } from "../core/errors.ts";
import { getModel } from "../state.ts";

/** Names no argument may have: as keys they'd reach the object's prototype. */
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);
/** Keep cuts list items (and titles) at this many characters. */
const MAX_ITEM_CHARS = 999;
/** The most a note's text may hold here. */
export const MAX_NOTE_CHARS = 20_000;
const MAX_LIST_ENTRIES = 200;
const TYPE_WORDS = new Map([
	["array", "a list"],
	["boolean", "true or false"],
	["integer", "a whole number"],
	["number", "a number"],
	["string", "a string"],
]);
/** Names every tool accepts for its title. */
const TITLE_ALIASES: Record<string, string> = {
	list: "title",
	list_name: "title",
	name: "title",
	note: "title",
	note_title: "title",
};

/** A JSON Schema property, carrying the TypeScript type it validates to. */
export interface Prop<T = unknown> {
	/** Phantom: the argument's TypeScript type. Never set. */
	readonly __type?: T;
	/** A blank string means something (clearing a title, replacing with nothing), so it isn't dropped as "not given". */
	readonly allowBlank?: boolean;
	readonly description?: string;
	readonly enum?: readonly string[];
	readonly items?: { type: "string" };
	/** A note body: tabs and newlines allowed, and much longer. */
	readonly multiline?: boolean;
	readonly type:
		| "array"
		| "boolean"
		| "integer"
		| "number"
		| "string"
		| readonly ("integer" | "string")[];
}

export const string = (
	description?: string,
	options: { allowBlank?: boolean } = {},
): Prop<string> => ({ description, type: "string", ...options });
export const noteText = (
	options: { allowBlank?: boolean } = {},
): Prop<string> => ({ multiline: true, type: "string", ...options });
export const strings = (description?: string): Prop<string[]> => ({
	description,
	items: { type: "string" },
	type: "array",
});
export const boolean = (description?: string): Prop<boolean> => ({
	description,
	type: "boolean",
});
export const integer = (description?: string): Prop<number> => ({
	description,
	type: "integer",
});
export const number = (description?: string): Prop<number> => ({
	description,
	type: "number",
});
export const stringOrInteger = (
	description?: string,
): Prop<number | string> => ({ description, type: ["string", "integer"] });
export const oneOf = <const V extends string[]>(
	values: V,
	description?: string,
): Prop<V[number]> => ({ description, enum: values, type: "string" });

export type ArgsOf<P extends Props, R extends keyof P> = {
	[K in Exclude<keyof P, R>]?: TypeOf<P[K]>;
} & {
	[K in R]: TypeOf<P[K]>;
};
/** What a tool returns: a JSON object (or a list of them), sent to the client as text. */
export type Result = Record<string, unknown> | Record<string, unknown>[];
type Props = Record<string, Prop>;

type TypeOf<P> = P extends Prop<infer T> ? T : never;

/** The argument every note tool takes for which note. */
export const NOTE_ARG = string(
	'The note: its title, what the user calls it ("my shopping list", "groceries"), or its id.',
);

/**
 * How fresh the notes must be before a tool runs: "read" (synced in the last few seconds), "write" (synced in the
 * last second, so a change isn't built on stale fields), or "none" (the tool syncs itself, or needn't).
 */
export type SyncNeed = "none" | "read" | "write";

export interface ToolSpec extends ToolFlags {
	/** Other names callers use for an argument ("items" for keep_append's lines). */
	aliases: Record<string, string>;
	/** Forgive slips in the arguments, check them, sync as `sync` says, and run the tool. */
	call: (raw: Record<string, unknown>, ctx: CallContext) => Promise<Result>;
	description: string;
	name: string;
	props: Props;
	required: string[];
	sync: SyncNeed;
}

interface ToolFlags {
	/** Irreversible, or reaches other people. */
	destructive?: boolean;
	/** Reaches outside the user's account (sharing). */
	openWorld?: boolean;
	/** Refused from a remote connector, which also reads web pages that could try to steer it. */
	refuseFromBridge?: boolean;
	/** Changes Keep (or this tool's saved settings). */
	write?: boolean;
}

interface ToolSettings extends ToolFlags {
	/** How fresh the notes must be first: by default "write" for a tool that writes, else "read". */
	sync?: SyncNeed;
}

export function defineTool<P extends Props, R extends keyof P & string = never>(
	spec: ToolSettings & {
		aliases?: Record<string, keyof P & string>;
		description: string;
		name: string;
		props: P;
		required?: R[];
		run: (args: ArgsOf<P, R>, ctx: CallContext) => Promise<Result> | Result;
	},
): ToolSpec {
	const { run, ...rest } = spec;
	const tool: ToolSpec = {
		...rest,
		aliases: spec.aliases ?? {},
		call: async (raw, ctx) => {
			const args = normalize(tool, raw);
			validate(tool, args);
			await syncFor(tool.sync);
			// validate() has checked every argument against props, so the cast is what it promises
			return await run(args as ArgsOf<P, R>, ctx);
		},
		required: spec.required ?? [],
		sync: spec.sync ?? (spec.write ? "write" : "read"),
	};
	return tool;
}

/** The schema as MCP clients see it. */
export function inputSchema(tool: ToolSpec): Record<string, unknown> {
	const properties = Object.fromEntries(
		Object.entries(tool.props).map(([k, p]) => [
			k,
			{
				type: p.type,
				...(p.description ? { description: p.description } : {}),
				...(p.enum ? { enum: p.enum } : {}),
				...(p.items ? { items: p.items } : {}),
			},
		]),
	);
	return {
		additionalProperties: false,
		properties,
		required: tool.required,
		type: "object",
	};
}

/**
 * Forgive the usual slips instead of costing a turn: null, a blank string or an empty list for "not given", a
 * misnamed argument ("items" for lines, "list" for title), one string where a list belongs, and blank entries in a
 * list. Two names for the same argument are left as they are, so validate() refuses the extra one.
 */
export function normalize(
	tool: ToolSpec,
	raw: Record<string, unknown>,
): Record<string, unknown> {
	const out = Object.create(null) as Record<string, unknown>;
	for (const [k, v] of Object.entries(raw)) {
		if (RESERVED_NAMES.has(k)) {
			throw new KeepError(`${JSON.stringify(k)} isn't an argument.`);
		}
		const target = Object.hasOwn(tool.props, k) ? k : aliasFor(tool, k);
		const name =
			target &&
			Object.hasOwn(tool.props, target) &&
			!Object.hasOwn(out, target) &&
			!Object.hasOwn(raw, target)
				? target
				: k;
		const prop = tool.props[name];
		const value = prop?.type === "array" ? asList(v) : v;
		if (!notGiven(value, prop)) {
			out[name] = value;
		}
	}
	return out;
}

export function validate(tool: ToolSpec, args: Record<string, unknown>): void {
	const unknown = Object.keys(args).filter(
		(k) => !Object.hasOwn(tool.props, k),
	);
	if (unknown.length) {
		throw new KeepError(
			`Unknown arguments ${JSON.stringify(unknown.sort())}; ${tool.name} takes ${JSON.stringify(Object.keys(tool.props).sort())}.`,
		);
	}
	for (const name of tool.required) {
		const value = args[name];
		if (value === undefined || (Array.isArray(value) && !value.length)) {
			throw new KeepError(`${name} is required.`);
		}
	}
	for (const [name, value] of Object.entries(args)) {
		const prop = tool.props[name];
		if (prop) {
			checkValue(name, value, prop);
		}
	}
}

/** The argument a misnamed one stands for, if any. */
function aliasFor(tool: ToolSpec, name: string): string | undefined {
	if (Object.hasOwn(tool.aliases, name)) {
		return tool.aliases[name];
	}
	return Object.hasOwn(TITLE_ALIASES, name) ? TITLE_ALIASES[name] : undefined;
}

/** A list argument as a list: one string becomes a list of it, and blank entries go. */
function asList(value: unknown): unknown {
	const list = typeof value === "string" ? [value] : value;
	return Array.isArray(list)
		? list.filter((x) => typeof x !== "string" || x.trim())
		: list;
}

/** One argument against its property; throws a KeepError saying what's wrong. */
function checkValue(name: string, value: unknown, prop: Prop): void {
	const types: readonly string[] =
		typeof prop.type === "string" ? [prop.type] : prop.type;
	if (types.includes("array") && Array.isArray(value)) {
		if (!value.every((x) => typeof x === "string" && x.trim())) {
			throw new KeepError(`${name} must be a list of non-empty strings.`);
		}
		if (
			value.length > MAX_LIST_ENTRIES ||
			(value as string[]).some(
				(x) => x.length > MAX_ITEM_CHARS || hasControl(x, false),
			)
		) {
			throw new KeepError(
				`${name}: at most ${String(MAX_LIST_ENTRIES)} single-line strings of up to ${String(MAX_ITEM_CHARS)} characters (Keep's limit).`,
			);
		}
		return;
	}
	if (types.includes("string") && typeof value === "string") {
		const multiline = Boolean(prop.multiline);
		if (hasControl(value, multiline)) {
			throw new KeepError(
				`${name} can't contain control characters${multiline ? " other than tabs and newlines." : " or newlines."}`,
			);
		}
		if (value.length > (multiline ? MAX_NOTE_CHARS : MAX_ITEM_CHARS)) {
			throw new KeepError(`${name} is too long.`);
		}
		if (prop.enum && !prop.enum.includes(value)) {
			throw new KeepError(
				`${name} is one of ${prop.enum.map((e) => JSON.stringify(e)).join(", ")}.`,
			);
		}
		return;
	}
	const isNumber = typeof value === "number" && Number.isFinite(value);
	if (
		(types.includes("boolean") && typeof value === "boolean") ||
		(types.includes("number") && isNumber) ||
		(types.includes("integer") && isNumber && Number.isInteger(value))
	) {
		return;
	}
	throw new KeepError(
		`${name} must be ${types.map((t) => TYPE_WORDS.get(t) ?? t).join(" or ")}.`,
	);
}

/** Whether text holds a control character (typing one presses a key: \r is Enter). Note text may hold tabs and newlines. */
function hasControl(value: string, multiline: boolean): boolean {
	for (const ch of value) {
		const code = ch.codePointAt(0) ?? 0;
		const allowed = multiline && (ch === "\t" || ch === "\n");
		if (
			!allowed &&
			(code < 0x20 ||
				code === 0x7f ||
				(!multiline && (code === 0x2028 || code === 0x2029)))
		) {
			return true;
		}
	}
	return false;
}

/** Whether a value means "not given": null, a blank string (unless blank means something), or an empty list. */
function notGiven(value: unknown, prop: Prop | undefined): boolean {
	if (value === null || value === undefined) {
		return true;
	}
	if (typeof value === "string") {
		return !value.trim() && takesString(prop) && !prop?.allowBlank;
	}
	return Array.isArray(value) && !value.length;
}

/** Bring the notes up to date as a tool needs. */
async function syncFor(need: SyncNeed): Promise<void> {
	if (need === "read") {
		await getModel().sync();
	} else if (need === "write") {
		await getModel().syncForWrite();
	}
}

/** Whether a property takes a string (alone, or as one of its types). */
function takesString(prop: Prop | undefined): boolean {
	return (
		prop?.type === "string" ||
		(Array.isArray(prop?.type) && prop.type.includes("string"))
	);
}
