/** keep_check_item: checking items off (and back on) in a list, or lines in a note. */
import type { CallContext } from "../core/context.ts";

import { Ambiguous, KeepError, NotFound } from "../core/errors.ts";
import { quote } from "../core/util.ts";
import { commit, Tx } from "../keep/changes.ts";
import { setChecked, setNoteRows } from "../keep/edits.ts";
import { isChecked, type KeepNode } from "../keep/nodes.ts";
import {
	bareLine,
	isDone,
	markDone,
	noteBullet,
	notePick,
	reopen,
} from "../match/noteLines.ts";
import { exactly } from "../match/words.ts";
import { getModel } from "../state.ts";
import {
	boolean,
	defineTool,
	NOTE_ARG,
	type Result,
	string,
	strings,
} from "./define.ts";
import { BULK_CHECK, CONFIRM_ARG, gate } from "./gate.ts";
import { pick, resolve } from "./resolve.ts";
import { listNow, SAMPLE_SIZE, summaryNames } from "./views.ts";

/** How many checked items a result names. */
const CHECKED_SHOWN = 50;

interface CheckTargets {
	/** Items already in the wanted state. */
	already: string[];
	/** Names that matched nothing (or several things). */
	missing: string[];
	targets: KeepNode[];
}

/** The item a name or id exactly means among those already checked (or unchecked), if any. */
function alreadyAs(
	list: KeepNode,
	ref: string,
	checked: boolean,
): KeepNode | undefined {
	const asked = getModel()
		.itemNodes(list)
		.filter((i) => isChecked(i) === checked);
	return (
		asked.find((i) => i.id === ref) ?? exactly(asked, ref, (i) => i.text ?? "")
	);
}

/** Refuse a call that found nothing to change and nothing already as asked: only names that matched nothing. */
function assertSomethingFound(
	changed: unknown[],
	already: string[],
	missing: string[],
): void {
	if (!changed.length && !already.length && missing.length) {
		throw new KeepError(missing.join(" "));
	}
}

/** Check (or uncheck) the items found in a list, behind a confirm_token when there are many. */
async function checkListItems(
	ctx: CallContext,
	list: KeepNode,
	found: CheckTargets,
	options: {
		args: Record<string, unknown>;
		checked: boolean;
		everything: boolean;
	},
): Promise<Result> {
	const { already, missing, targets } = found;
	const { checked } = options;
	const verb = checked ? "checked" : "unchecked";
	assertSomethingFound(targets, already, missing);
	const preview = gate(
		ctx,
		options.args,
		targets.map((i) => i.id),
		{
			count: targets.length,
			sample: targets.slice(0, SAMPLE_SIZE).map((i) => i.text),
			would: checked ? "check" : "uncheck",
		},
		{ over: BULK_CHECK },
	);
	if (preview) {
		return preview;
	}
	if (targets.length) {
		const tx = new Tx();
		for (const item of targets) {
			setChecked(tx, list, item, checked);
		}
		await commit(ctx, tx, {
			summary: `${verb} ${summaryNames(targets.map((i) => i.text))} in ${quote(list.title)}`,
		});
	}
	return {
		in: list.title,
		[verb]: targets.slice(0, CHECKED_SHOWN).map((i) => i.text),
		...(already.length ? { already } : {}),
		...(missing.length ? { not_found: missing } : {}),
		...(options.everything && !targets.length
			? { hint: "Nothing to change." }
			: {}),
		...listNow(list),
	};
}

/** A note has no checkboxes: checking a line swaps its bullet for a check mark (unchecking swaps it back). */
async function checkNoteLines(
	ctx: CallContext,
	note: KeepNode,
	refs: string[],
	checked: boolean,
): Promise<Result> {
	if (!refs.length) {
		throw new KeepError(
			`${quote(note.title)} is a note: name the lines to check off.`,
		);
	}
	const rows = getModel().noteRows(note);
	const bullet = noteBullet(rows);
	const changed: string[] = [];
	const already: string[] = [];
	const missing: string[] = [];
	for (const ref of refs) {
		try {
			const at = notePick(rows, ref, { done: !checked });
			const row = rows[at] ?? "";
			rows[at] = checked ? markDone(row) : reopen(row, bullet);
			changed.push(bareLine(row));
		} catch (error) {
			// a name for a line already as asked (exactly: a close one might be something else)
			const asIs =
				error instanceof NotFound
					? exactly(
							rows.filter((row) => bareLine(row) && isDone(row) === checked),
							ref,
							bareLine,
						)
					: undefined;
			if (asIs !== undefined) {
				already.push(bareLine(asIs));
			} else if (error instanceof NotFound || error instanceof Ambiguous) {
				missing.push(error.message);
			} else {
				throw error;
			}
		}
	}
	assertSomethingFound(changed, already, missing);
	if (changed.length) {
		const tx = new Tx();
		setNoteRows(tx, note, rows);
		await commit(ctx, tx, {
			summary: `${checked ? "checked" : "unchecked"} ${summaryNames(changed)} in note ${quote(note.title)}`,
		});
	}
	return {
		[checked ? "checked" : "unchecked"]: changed,
		in: note.title,
		type: "note",
		...(already.length ? { already } : {}),
		...(missing.length ? { not_found: missing } : {}),
	};
}

/** Every item not yet in the wanted state, except the spared ones (a sub-item can't be spared if its item isn't). */
function everythingBut(
	list: KeepNode,
	spare: string[],
	checked: boolean,
): CheckTargets {
	// only items still to change can be spared: "but the chocolate" means the open "Dark chocolate", not an old
	// checked "Chocolate". A name that's only among the items already done has nothing to spare; a name that matches
	// nothing at all stops the call, since going ahead would change the very thing the user meant to keep.
	const stillToChange = (i: KeepNode) => isChecked(i) !== checked;
	const unknown: string[] = [];
	const spared = spare.flatMap((ref) => {
		try {
			return [pick(list, ref, { among: stillToChange })];
		} catch (error) {
			if (!(error instanceof NotFound)) {
				throw error;
			}
			if (!matchesSomething(list, ref)) {
				unknown.push(ref);
			}
			return []; // nothing left to change by that name
		}
	});
	if (unknown.length) {
		throw new NotFound(
			`Nothing changed: nothing in ${quote(list.title)} matches ${unknown.map((r) => quote(r)).join(", ")}, the item(s) to leave as they are. Check the name and try again.`,
		);
	}
	const sparedIds = new Set(spared.map((i) => i.id));
	for (const sub of spared.filter((i) => i.superListItemId)) {
		if (!sparedIds.has(sub.superListItemId ?? "")) {
			const parent = getModel().nodes.get(sub.superListItemId ?? "");
			throw new KeepError(
				`${quote(sub.text)} is a sub-item of ${quote(parent?.text)}, and Keep checks sub-items with their item. Spare ${quote(parent?.text)} too, or check items by name.`,
			);
		}
	}
	return {
		already: [],
		missing: [],
		targets: getModel()
			.itemNodes(list)
			.filter(
				(i) =>
					isChecked(i) !== checked &&
					!sparedIds.has(i.id) &&
					!sparedIds.has(i.superListItemId ?? ""),
			),
	};
}

/** Whether a name matches anything in a list (several things count). */
function matchesSomething(list: KeepNode, ref: string): boolean {
	try {
		pick(list, ref);
		return true;
	} catch (error) {
		if (error instanceof Ambiguous) {
			return true;
		}
		if (error instanceof NotFound) {
			return false;
		}
		throw error;
	}
}

/** The items a check call names. */
function namedTargets(
	list: KeepNode,
	refs: string[],
	checked: boolean,
): CheckTargets {
	const found: CheckTargets = { already: [], missing: [], targets: [] };
	for (const ref of refs) {
		try {
			const item = pick(list, ref, { checked: !checked });
			if (!found.targets.includes(item)) {
				found.targets.push(item);
			}
		} catch (error) {
			if (error instanceof Ambiguous) {
				found.missing.push(error.message);
				continue;
			}
			if (!(error instanceof NotFound)) {
				throw error;
			}
			// a name (or id) for an item already as asked (exactly: a close one might be something else)
			const done = alreadyAs(list, ref, checked);
			if (done) {
				found.already.push(done.text ?? "");
			} else {
				found.missing.push(error.message);
			}
		}
	}
	return found;
}

export const keepCheckItem = defineTool({
	aliases: { lines: "items" },
	description:
		"Check off items in a Keep list (checked: false unchecks). Matches exact text first, then one close match ('eggs' finds " +
		'\'Eggs (2 dozen)\'). all: true for "I bought everything"; all_except for "everything but the socks". In a note, checking ' +
		`a line marks it with a check mark. More than ${String(BULK_CHECK)} at once needs a confirm_token. Returns the list afterwards.`,
	name: "keep_check_item",
	props: {
		all: boolean(),
		all_except: strings(),
		checked: boolean(),
		confirm: CONFIRM_ARG,
		item: string(),
		items: strings(),
		title: NOTE_ARG,
	},
	required: ["title"],
	async run(args, ctx) {
		const target = resolve(args.title);
		const checked = args.checked ?? true;
		const refs = [...(args.items ?? []), ...(args.item ? [args.item] : [])];
		if (target.type === "NOTE") {
			return checkNoteLines(ctx, target, refs, checked);
		}
		const everything = args.all === true || args.all_except !== undefined;
		if (everything === Boolean(refs.length)) {
			throw new KeepError(
				everything
					? "Give items, or all / all_except, not both."
					: "Give item, items, all: true, or all_except.",
			);
		}
		const found = everything
			? everythingBut(target, args.all_except ?? [], checked)
			: namedTargets(target, refs, checked);
		return checkListItems(ctx, target, found, {
			args,
			checked,
			everything,
		});
	},
	write: true,
});
