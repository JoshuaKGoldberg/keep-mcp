/** keep_append: adding to a list or a note, without duplicating what's there. */
import type { CallContext } from "../core/context.ts";
import type { KeepNode } from "../keep/nodes.ts";

import { quote } from "../core/util.ts";
import { commit, Tx } from "../keep/changes.ts";
import { assertCanNest, setChecked, setNoteRows } from "../keep/edits.ts";
import { place, placement, regroup, STEP } from "../keep/positions.ts";
import {
	bareLine,
	BULLET,
	insertUnderHeading,
	isDone,
	noteBullet,
	notePick,
	reopen,
	withText,
} from "../match/noteLines.ts";
import { key, nonEmpty, sameItem, saysMore } from "../match/words.ts";
import { getModel } from "../state.ts";
import {
	boolean,
	defineTool,
	NOTE_ARG,
	oneOf,
	type Result,
	string,
	strings,
} from "./define.ts";
import { latest, pick, resolve } from "./resolve.ts";
import { listNow, summaryNames } from "./views.ts";

interface Added {
	added: string[];
	already: string[];
	/** An item already there with another amount ("Milk" when "2 gallons of milk" was asked for). */
	amountDiffers: boolean;
	reAdded: string[];
}

/** How keep_append adds: skipping what's there (dedupe), where, and under what. */
interface AppendOptions {
	dedupe: boolean;
	/** Change an item's (or a note line's) amount instead of leaving it. */
	mergeQuantity?: boolean;
	position?: "bottom" | "top";
	/** A list item to add under, or a heading line in a note. */
	under?: string;
}

const emptyAdded = (): Added => ({
	added: [],
	already: [],
	amountDiffers: false,
	reAdded: [],
});

/** How a result shows an item's text changing: "Milk -> 2 gallons of milk". */
const changedText = (from: string | undefined, to: string): string =>
	`${from ?? ""} -> ${to}`;

/** The history line for an append. */
const addedSummary = (r: Added, to: KeepNode): string =>
	`added ${summaryNames([...r.added, ...r.reAdded])} to ${quote(to.title)}`;

const addedResult = (
	r: Added,
	to: "list" | "note",
): Record<string, unknown> => ({
	...(r.added.length ? { added: r.added } : {}),
	...(r.reAdded.length ? { re_added: r.reAdded } : {}),
	...(r.already.length ? { already: r.already } : {}),
	...(r.amountDiffers
		? {
				hint:
					to === "list"
						? "To change an amount, pass merge_quantity: true or use keep_edit_item."
						: "To change an amount, pass merge_quantity: true.",
			}
		: {}),
});

async function appendToList(
	ctx: CallContext,
	list: KeepNode,
	lines: string[],
	options: AppendOptions,
): Promise<Result> {
	const tx = new Tx();
	const where = placement(list, options.position);
	const under = options.under
		? pick(list, options.under, { checked: false })
		: undefined;
	if (under) {
		assertCanNest(list, undefined, under);
	}
	const underId = under?.id ?? null;
	const result = emptyAdded();
	const seen: string[] = [];
	let sort: number | undefined;
	// at the top, add in reverse so the lines read in order
	for (const line of where === "bottom" ? lines : [...lines].reverse()) {
		if (options.dedupe && seen.some((s) => sameItem(s, line))) {
			result.already.push(line); // twice in this call
			continue;
		}
		seen.push(line);
		const same = options.dedupe
			? getModel()
					.itemNodes(list)
					.filter((i) => sameItem(i.text, line))
			: [];
		const open = same.find((i) => !i.checked);
		if (open) {
			const text = recordOpen(result, {
				line,
				mergeQuantity: options.mergeQuantity,
				place: "on the list",
				was: open.text ?? "",
			});
			if (text !== undefined) {
				tx.edit(open).text = text;
			}
			continue;
		}
		sort =
			sort === undefined
				? place(tx, list, where, { under: underId })
				: sort + (where === "top" ? STEP : -STEP);
		const earlier = nonEmpty(same);
		if (earlier) {
			result.reAdded.push(
				revive(tx, list, latest(earlier), { line, sort, under: underId }),
			);
		} else {
			tx.makeItem(list, { sort, text: line, under: underId });
			result.added.push(line);
		}
	}
	if (tx.changed.size) {
		regroup(tx, list);
		await commit(ctx, tx, {
			summary: addedSummary(result, list),
		});
	}
	if (where === "top") {
		result.added.reverse();
		result.reAdded.reverse();
	}
	return {
		position: where,
		to: list.title,
		...addedResult(result, "list"),
		...listNow(list),
	};
}

/** Lines into a note: in its bullet style, under a heading if asked, skipping lines already there. */
async function appendToNote(
	ctx: CallContext,
	note: KeepNode,
	lines: string[],
	options: AppendOptions,
): Promise<Result> {
	const rows = getModel().noteRows(note);
	const bullet = noteBullet(rows);
	/** The line holding an item: an open one first (a done one is reopened only when there's no open one). */
	const lineOf = (text: string) => {
		const matching = (row: string) => sameItem(bareLine(row), text);
		const open = rows.findIndex((row) => matching(row) && !isDone(row));
		const at = open < 0 ? rows.findIndex(matching) : open;
		return at < 0 ? undefined : at;
	};
	const result = emptyAdded();
	const added: string[] = [];
	const newRows: string[] = [];
	for (const line of lines) {
		const bare = bareLine(line);
		const at = lineOf(bare);
		if (
			options.dedupe &&
			(added.some((a) => sameItem(a, bare)) || at !== undefined)
		) {
			const row = at === undefined ? undefined : rows[at];
			if (at === undefined || row === undefined) {
				result.already.push(line); // twice in this call
				continue;
			}
			const was = bareLine(row);
			if (isDone(row)) {
				const { report, text } = revivedText(was, bare, line);
				const opened = reopen(row, bullet);
				rows[at] = text === undefined ? opened : withText(opened, text);
				result.reAdded.push(report);
				continue;
			}
			const text = recordOpen(result, {
				line: bare,
				mergeQuantity: options.mergeQuantity,
				place: "in the note",
				shown: line,
				was,
			});
			if (text !== undefined) {
				rows[at] = withText(row, text);
			}
			continue;
		}
		added.push(bare);
		newRows.push(BULLET.test(line) || !bullet ? line : bullet + line);
		result.added.push(line);
	}
	if (newRows.length) {
		if (options.under) {
			insertUnderHeading(rows, notePick(rows, options.under), newRows);
		} else if (options.position === "top") {
			rows.unshift(...newRows);
		} else {
			while (rows.length && !rows.at(-1)?.trim()) {
				rows.pop();
			}
			rows.push(...newRows);
		}
	}
	if (newRows.length || result.reAdded.length) {
		const tx = new Tx();
		setNoteRows(tx, note, rows);
		await commit(ctx, tx, {
			summary: addedSummary(result, note),
		});
	}
	return { to: note.title, type: "note", ...addedResult(result, "note") };
}

/**
 * The new text for an item already there as `was`, when the line being added says more than it does ("Milk" ->
 * "2 gallons of milk"); undefined when they read the same, or the line adds nothing ("milk" for "2 gallons of milk").
 * A checked-off item comes back with it.
 */
function newerText(was: string, line: string): string | undefined {
	return key(was) !== key(line) && saysMore(line) ? line : undefined;
}

/**
 * Record what adding a line does to an open item already there as `was` (`place`: where it is, for the result):
 * nothing, its new text with merge_quantity (returned, to write), or else a different amount to point out.
 */
function recordOpen(
	result: Added,
	found: {
		line: string;
		mergeQuantity: boolean | undefined;
		place: string;
		/** The line as given, for the result (a note's line may carry a bullet). */
		shown?: string;
		was: string;
	},
): string | undefined {
	const { line, mergeQuantity, place, was } = found;
	const shown = found.shown ?? line;
	const text = newerText(was, line);
	if (text === undefined) {
		result.already.push(shown);
	} else if (mergeQuantity) {
		result.reAdded.push(changedText(was, text));
		return text;
	} else {
		result.already.push(`${shown} (${place} as ${quote(was)})`);
		result.amountDiffers = true;
	}
	return undefined;
}

/** Bring back an item checked off earlier (instead of adding a duplicate), at `sort`, with the new text if it says more. */
function revive(
	tx: Tx,
	list: KeepNode,
	old: KeepNode,
	to: { line: string; sort: number; under: null | string },
): string {
	const { line, sort, under } = to;
	if (under) {
		assertCanNest(list, old);
	}
	const edited = setChecked(tx, list, old, false, {
		staysUnder: (old.superListItemId ?? null) === under,
	});
	edited.sortValue = sort;
	edited.superListItemId = under;
	const { report, text } = revivedText(old.text ?? "", line);
	if (text !== undefined) {
		edited.text = text; // "2 gallons of milk" brings back "Milk" with the new amount
	}
	return report;
}

/**
 * A checked-off item brought back by a line: its new text, if the line says more, and how the result shows it
 * (`shown`: the line as given).
 */
function revivedText(
	was: string,
	line: string,
	shown = line,
): { report: string; text: string | undefined } {
	const text = newerText(was, line);
	return { report: text === undefined ? shown : changedText(was, text), text };
}

export const keepAppend = defineTool({
	aliases: {
		entries: "lines",
		item: "lines",
		items: "lines",
		line: "lines",
		text: "lines",
	},
	description:
		'Add to a Keep list or note. One item per entry in lines: split "milk, eggs and bread" into three. No need to read first: ' +
		"items already on the list are skipped (amounts aside: '2 gallons of milk' is milk), and ones checked off earlier come " +
		"back instead of being duplicated, so recipe ingredients only add what's missing. In a note, lines get its bullet style " +
		"and can go under a heading. Returns the list afterwards.",
	name: "keep_append",
	props: {
		dedupe: boolean("Default true. false always adds new items."),
		lines: strings(),
		merge_quantity: boolean(
			"If the item is already there with another amount, change its text to the new one.",
		),
		position: oneOf(
			["top", "bottom"],
			"Default: the list's own setting for new items.",
		),
		title: NOTE_ARG,
		under: string(
			"A top-level list item to add them under as sub-items, or a heading line in a note.",
		),
	},
	required: ["title", "lines"],
	async run(args, ctx) {
		const target = resolve(args.title);
		const lines = args.lines.map((l) => l.trim());
		const options = {
			dedupe: args.dedupe ?? true,
			mergeQuantity: args.merge_quantity,
			position: args.position,
			under: args.under,
		};
		return target.type === "NOTE"
			? appendToNote(ctx, target, lines, options)
			: appendToList(ctx, target, lines, options);
	},
	write: true,
});
