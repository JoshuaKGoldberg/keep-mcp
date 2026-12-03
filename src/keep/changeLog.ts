import type { CallContext } from "../core/context.ts";
import type { ChangeRecord } from "./records.ts";

import { now } from "../core/util.ts";
import { JsonLinesLog } from "./jsonLines.ts";

export interface ChangeEntry {
	before: ChangeRecord[];
	caller?: string;
	kind: ChangeKind;
	/** Some of it may not have reached Google (or, for an undo, it didn't go through). */
	partial?: boolean;
	/** Ids undo gave to nodes it made again. */
	remap?: Record<string, string>;
	seq: number;
	summary: string;
	t: string;
	tool: string;
	/** For an undo: the change it reversed (if partial, the one it tried). */
	undid?: number;
	/** The entry's format: LOG_VERSION, or none for the Python version's first entries. */
	v?: number;
}

/**
 * change: an undoable change. info: logged for history only (sharing, emptying the trash, labels). undo: an undo
 * (with records, so it can be reversed by seq). label: the Python version's name for info.
 */
export type ChangeKind = "change" | "info" | "label" | "undo";

/** The format this log writes (the Python version's first entries had none, and can't be undone). */
export const LOG_VERSION = 2;

/** What a caller says about an entry: the rest (who, when, which tool, its number) the log fills in. */
export type NewEntry = Omit<ChangeEntry, "caller" | "seq" | "t" | "tool" | "v">;

/** The log of changes made through these tools. */
export class ChangeLog {
	readonly #log: JsonLinesLog<ChangeEntry>;

	constructor(file: string) {
		this.#log = new JsonLinesLog(file, { bytes: 2_000_000, lines: 1000 });
	}

	append(ctx: CallContext, entry: NewEntry): ChangeEntry {
		const full: ChangeEntry = {
			...entry,
			caller: ctx.caller,
			seq: (this.entries().at(-1)?.seq ?? 0) + 1,
			t: now(),
			tool: ctx.tool,
			v: LOG_VERSION,
		};
		this.#log.append([full]);
		return full;
	}

	entries(): ChangeEntry[] {
		return this.#log.entries();
	}
}
