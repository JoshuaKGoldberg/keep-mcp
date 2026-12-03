import type { CallContext } from "../core/context.ts";

import { KeepError } from "../core/errors.ts";
import {
	HOUR_MS,
	lastSpan,
	localTime,
	newId,
	parseTime,
	quote,
} from "../core/util.ts";
import { getChanges, getModel } from "../state.ts";
import { type ChangeEntry, LOG_VERSION } from "./changeLog.ts";
import { commit, Tx } from "./changes.ts";
import {
	deleted,
	displayName,
	type KeepNode,
	newTimestamps,
	setTrashed,
} from "./nodes.ts";
import {
	type ChangeRecord,
	type Creation,
	field,
	type FieldChange,
	fieldNames,
	fieldsOf,
	sameValue,
	setField,
	type UndoField,
} from "./records.ts";

/** By default, undo reaches back this far, and only to the caller's own changes. */
export const UNDO_WINDOW_MS = HOUR_MS;
/** How many changes a "nothing of your own to undo" message offers instead. */
const OTHERS_SHOWN = 3;
/** How many left-alone nodes an undo result names. */
const LEFT_ALONE_SHOWN = 20;

export interface UndoResult extends Record<string, unknown> {
	left_alone?: string[];
	/** Changes with nothing left to put back (everything was changed again since). */
	not_undone?: { seq: number; was: string }[];
	undone: Undone[];
}

interface Undone {
	seq: number;
	/** This undo's own number: keep_undo with it as seq puts the change back. */
	undo_seq: number;
	was: string;
	when: string | undefined;
}

/** Reversing one change: the edits, the ids of nodes made again, and what had to be left alone. */
class Reversal {
	readonly conflicts: string[] = [];
	readonly made = new Map<string, string>();
	readonly tx = new Tx();
	readonly #ids: IdMap;
	/** Notes this reversal leaves alone (changed since they were made): what's in them stays too. */
	readonly #kept = new Set<string>();
	#madeById: Map<string, Creation> | undefined;
	/** Everything the change did, for judging a note by what was made in it. */
	readonly #records: ChangeRecord[];
	/** Notes this reversal trashes: what's in them stays, for a restore from the trash. */
	readonly #trashing = new Set<string>();

	/** What this change made, by the id each node has now. */
	get #made(): Map<string, Creation> {
		this.#madeById ??= new Map(
			this.#records.flatMap((r) =>
				"absent" in r ? [[this.#ids.follow(r.id), r] as const] : [],
			),
		);
		return this.#madeById;
	}

	constructor(ids: IdMap, records: ChangeRecord[]) {
		this.#ids = ids;
		this.#records = records;
	}

	apply(record: ChangeRecord): void {
		const current = getModel().nodes.get(this.#ids.follow(record.id));
		if ("absent" in record) {
			this.#unmake(record, current);
		} else if ("deleted" in record) {
			this.#remake(record.snap, record.id, current);
		} else {
			this.#restore(record, current);
		}
	}

	/** A recorded field's value as it reads now: an item's id is the one it has now, if it was made again. */
	#asNow(f: UndoField, value: unknown): unknown {
		return f === "superListItemId" ? this.#remapped(value) : value;
	}

	/** Why a node can't go back under an item (Keep has one level of sub-items), or undefined if it can. */
	#cannotNest(node: KeepNode, under: KeepNode | undefined): string | undefined {
		if (!under || deleted(under)) {
			return "the item it was under is gone";
		}
		if (under.superListItemId) {
			return "the item it was under is a sub-item now";
		}
		const view = (n: KeepNode) => this.tx.changed.get(n.id) ?? n;
		const hasSubItems = [...getModel().nodes.values()].some(
			(n) => view(n).superListItemId === node.id && !deleted(view(n)),
		);
		return hasSubItems ? "it has sub-items of its own now" : undefined;
	}

	/** Whether a node this change made has changed since (a note counts as changed if what was made in it has). */
	#changedSinceMade(record: Creation, current: KeepNode): boolean {
		const fields = fieldNames(record.created).filter((f) => f !== "sortValue");
		const made = Object.fromEntries(
			fields.map((f) => [f, this.#asNow(f, record.created[f])]),
		);
		if (!sameValue(fieldsOf(current, fields), made)) {
			return true;
		}
		// what's in it (a note's items, an item's sub-items): anything added since, or made with it and changed since
		const inside = (n: KeepNode) =>
			current.parentId === "root"
				? n.parentId === current.id
				: n.superListItemId === current.id;
		return [...getModel().nodes.values()].some((n) => {
			if (!inside(n)) {
				return false;
			}
			const made = this.#made.get(n.id);
			return !made || this.#changedSinceMade(made, n);
		});
	}

	/** The id a node has now, counting the ones this reversal made again. */
	#now(id: string): string {
		return this.made.get(id) ?? this.#ids.follow(id);
	}

	/** Make a deleted node again, under a new id (Keep doesn't bring back deleted ids). */
	#remake(snap: KeepNode, oldId: string, current: KeepNode | undefined): void {
		if (current) {
			return;
		}
		const n = structuredClone(snap);
		delete n.serverId;
		n.id = newId();
		this.made.set(oldId, n.id);
		n.timestamps = newTimestamps();
		n.parentId = this.#now(n.parentId ?? "");
		n.superListItemId = this.#underNow(n.superListItemId, n);
		const parent =
			getModel().nodes.get(n.parentId) ?? this.tx.changed.get(n.parentId);
		if (n.type === "LIST_ITEM" && !parent) {
			this.conflicts.push(`${quote(n.text)} (its list is gone)`);
			return;
		}
		n.parentServerId = parent?.serverId ?? null;
		this.tx.make(n);
	}

	/** A recorded superListItemId as it reads now: the item it named may have been made again under a new id. */
	#remapped(value: unknown): unknown {
		return typeof value === "string" ? this.#now(value) : value;
	}

	/** Put back the fields a change changed, unless they've changed again since. */
	#restore(record: FieldChange, current: KeepNode | undefined): void {
		if (!current) {
			this.conflicts.push(
				`${displayName({ ...record.after, id: record.id })} (deleted since)`,
			);
			return;
		}
		const fields = fieldNames(record.fields);
		const unchanged = fields.filter((f) =>
			sameValue(field(current, f), this.#asNow(f, record.after[f])),
		);
		const moved = fields.filter((f) => !unchanged.includes(f));
		if (moved.some((f) => f !== "sortValue")) {
			this.conflicts.push(
				`${displayName(current)}: ${JSON.stringify(moved.sort())} changed since`,
			);
		}
		if (unchanged.length) {
			const n = this.tx.edit(current);
			for (const f of unchanged) {
				setField(
					n,
					f,
					f === "superListItemId"
						? this.#underNow(record.fields[f], n)
						: record.fields[f],
				);
			}
		}
	}

	/**
	 * The item a recorded superListItemId puts a node under, as it can be now: remapped if it was made again, and none
	 * (top level, said so in the result) if it's gone, since Keep keeps no sub-item of a missing item.
	 */
	#underNow(value: unknown, node: KeepNode): null | string {
		const id = this.#remapped(value);
		if (typeof id !== "string") {
			return null;
		}
		const under = this.tx.changed.get(id) ?? getModel().nodes.get(id);
		const refused = this.#cannotNest(node, under);
		if (refused !== undefined || !under) {
			this.conflicts.push(
				`${quote(node.text)} (${refused ?? "the item it was under is gone"}, so it's back at the top level)`,
			);
			return null;
		}
		if (under.checked && !node.checked) {
			this.tx.edit(under).checked = false; // Keep won't keep a checked item over an unchecked one
		}
		return id;
	}

	/**
	 * Take away what a change made, unless it's been changed since: a note goes to the trash with what's in it; an
	 * item is deleted (unless its note is going to the trash, or is being left alone: either way it stays in it).
	 */
	#unmake(record: Creation, current: KeepNode | undefined): void {
		if (!current) {
			return;
		}
		const parentId = current.parentId ?? "";
		if (this.#kept.has(parentId) || this.#trashing.has(parentId)) {
			return;
		}
		if (this.#changedSinceMade(record, current)) {
			this.conflicts.push(
				`${displayName(current)} (changed since it was made)`,
			);
			if (parentId === "root") {
				this.#kept.add(current.id);
			}
			return;
		}
		if (parentId === "root") {
			setTrashed(this.tx.edit(current), true);
			this.#trashing.add(current.id);
		} else {
			this.tx.delete(current);
		}
	}
}

/** Follows the ids that undos gave to nodes they made again. */
export class IdMap {
	readonly #map = new Map<string, string>();

	constructor(entries: ChangeEntry[] = []) {
		for (const e of entries) {
			this.add(new Map(Object.entries(e.remap ?? {})));
		}
	}

	add(made: Map<string, string>): void {
		for (const [from, to] of made) {
			this.#map.set(from, to);
		}
	}

	/** The id a node has now (itself, if it was never made again). Stops at a cycle rather than looping. */
	follow(id: string): string {
		let at = id;
		const seen = new Set<string>();
		for (
			let next = this.#map.get(at);
			next !== undefined && !seen.has(at);
			next = this.#map.get(at)
		) {
			seen.add(at);
			at = next;
		}
		return at;
	}
}

/**
 * The changes keep_undo would reverse: change `seq` (any undoable entry, an undo included), or the caller's latest
 * changes from the last UNDO_WINDOW_MS, or anyone's with `anyCaller`.
 */
export function changesToUndo(
	ctx: CallContext,
	options: { anyCaller?: boolean; seq?: number; steps: number },
): ChangeEntry[] {
	const entries = getChanges().entries();
	const undone = undoneSeqs(entries);
	const open = entries
		.filter((e) => undoable(e) && !undone.has(e.seq))
		.reverse();
	if (options.seq !== undefined) {
		const one = open.filter((e) => e.seq === options.seq);
		if (!one.length) {
			throw new KeepError(
				`Change #${String(options.seq)} isn't there to undo (already undone, or not a change). keep_history lists them.`,
			);
		}
		return one;
	}
	const tried = triedInVain(entries);
	const changes = open.filter((e) => e.kind === "change" && !tried.has(e.seq));
	if (options.anyCaller) {
		return changes.slice(0, options.steps);
	}
	const cut = new Date(Date.now() - UNDO_WINDOW_MS);
	const mine = changes.filter(
		(e) => e.caller === ctx.caller && (parseTime(e.t) ?? cut) >= cut,
	);
	if (!mine.length) {
		const others = changes
			.slice(0, OTHERS_SHOWN)
			.map((e) => ({ seq: e.seq, was: e.summary, when: localTime(e.t) }));
		throw new KeepError(
			`This conversation hasn't changed Keep in ${lastSpan(UNDO_WINDOW_MS)}, so there's nothing of its own to undo. ` +
				`Other recent changes (undo one with seq, after checking with the user): ${JSON.stringify(others)}`,
		);
	}
	return mine.slice(0, options.steps);
}

/** Whether keep_undo can reverse an entry: a change or an undo, in this format, that changed something. */
export function undoable(e: ChangeEntry): boolean {
	return (
		(e.kind === "change" || e.kind === "undo") &&
		e.v === LOG_VERSION &&
		e.before.length > 0
	);
}

/**
 * Reverse these changes, newest first: put back the fields they changed (unless changed again since), make deleted
 * items again, and trash what they made (unless changed since). Each undo is itself logged, so it can be reversed.
 */
export async function undoChanges(
	ctx: CallContext,
	todo: ChangeEntry[],
): Promise<UndoResult> {
	const ids = new IdMap(getChanges().entries());
	const undone: Undone[] = [];
	const notUndone: { seq: number; was: string }[] = [];
	const leftAlone: string[] = [];
	for (const entry of todo) {
		const reversal = new Reversal(ids, entry.before);
		for (const record of [...entry.before].sort(
			(a, b) => applyOrder(a) - applyOrder(b),
		)) {
			reversal.apply(record);
		}
		leftAlone.push(...reversal.conflicts);
		const summary = `undid #${String(entry.seq)}: ${entry.summary}`;
		const logged = await commit(ctx, reversal.tx, {
			kind: "undo",
			remap: reversal.made,
			summary,
			undid: entry.seq,
		});
		ids.add(reversal.made);
		if (logged) {
			undone.push({
				seq: entry.seq,
				undo_seq: logged.seq,
				was: entry.summary,
				when: localTime(entry.t),
			});
		} else {
			// everything was changed since: nothing was undone. Noted, so a plain keep_undo moves on to older
			// changes (this one can still be tried by seq).
			getChanges().append(ctx, {
				before: [],
				kind: "undo",
				partial: true,
				summary,
				undid: entry.seq,
			});
			notUndone.push({ seq: entry.seq, was: entry.summary });
		}
	}
	return {
		undone,
		...(notUndone.length ? { not_undone: notUndone } : {}),
		...(leftAlone.length
			? { left_alone: leftAlone.slice(0, LEFT_ALONE_SHOWN) }
			: {}),
	};
}

/**
 * The seqs of changes that stand undone. An undo that didn't go through (partial) doesn't count, and undoing an undo
 * puts its change back, so that change counts as not undone again.
 */
export function undoneSeqs(entries: ChangeEntry[]): Set<number> {
	const bySeq = new Map(entries.map((e) => [e.seq, e]));
	const undone = new Set<number>();
	for (const e of entries) {
		if (e.kind !== "undo" || e.partial || e.undid === undefined) {
			continue;
		}
		undone.add(e.undid);
		const target = bySeq.get(e.undid);
		if (target?.kind === "undo" && target.undid !== undefined) {
			undone.delete(target.undid);
		}
	}
	return undone;
}

/** Notes made first (so their items know whether they stay), then deleted parents before deleted sub-items. */
function applyOrder(record: ChangeRecord): number {
	if ("absent" in record) {
		return getModel().nodes.get(record.id)?.parentId === "root" ? 0 : 1;
	}
	if ("deleted" in record) {
		return record.snap.superListItemId ? 3 : 2;
	}
	return 4;
}

/** Changes an undo found nothing left to put back in (everything changed since): plain keep_undo passes over them. */
function triedInVain(entries: ChangeEntry[]): Set<number> {
	return new Set(
		entries.flatMap((e) =>
			e.kind === "undo" &&
			e.partial &&
			!e.before.length &&
			e.undid !== undefined
				? [e.undid]
				: [],
		),
	);
}
