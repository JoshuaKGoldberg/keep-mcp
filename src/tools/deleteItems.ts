/** Deleting list items (or a note's lines), and clearing a list's checked items. */
import type { CallContext } from "../core/context.ts";
import type { KeepNode } from "../keep/nodes.ts";

import { DAY_MS, descending, isBefore, quote } from "../core/util.ts";
import { commit, Tx } from "../keep/changes.ts";
import { setNoteRows } from "../keep/edits.ts";
import { bareLine, notePick } from "../match/noteLines.ts";
import { identity } from "../match/words.ts";
import { getActivity, getModel } from "../state.ts";
import {
	boolean,
	defineTool,
	NOTE_ARG,
	number,
	type Result,
	strings,
} from "./define.ts";
import {
	BULK_DELETE,
	CONFIRM_ARG,
	DRY_RUN_ARG,
	gate,
	type Preview,
} from "./gate.ts";
import { needList, pick, resolve } from "./resolve.ts";
import { listNow, SAMPLE_SIZE, summaryNames, UNDO_HINT } from "./views.ts";

/** Delete list items (and their sub-items). */
async function deleteItems(
	ctx: CallContext,
	list: KeepNode,
	named: KeepNode[],
	args: Record<string, unknown>,
	what: string,
): Promise<Result> {
	// sub-items go with their item, and count toward the preview
	const doomed = [
		...new Set(
			named.flatMap((item) => [item, ...getModel().subItems(list, item)]),
		),
	];
	const preview = deletePreview(
		ctx,
		args,
		doomed.map((i) => i.id),
		doomed.map((i) => i.text),
	);
	if (preview) {
		return preview;
	}
	const tx = new Tx();
	for (const item of doomed) {
		tx.delete(item);
	}
	await commit(ctx, tx, {
		summary: `deleted ${what} from ${quote(list.title)}`,
	});
	return {
		deleted: doomed.length,
		from: list.title,
		...(doomed.length
			? {
					hint: UNDO_HINT,
					items: doomed.slice(0, SAMPLE_SIZE).map((i) => i.text),
				}
			: {}),
		...listNow(list),
	};
}

/** Remove lines from a note, with the same preview rules as list items. */
async function deleteNoteLines(
	ctx: CallContext,
	note: KeepNode,
	refs: string[],
	args: Record<string, unknown>,
): Promise<Result> {
	const rows = getModel().noteRows(note);
	const doomed = [...new Set(refs.map((ref) => notePick(rows, ref)))].sort(
		(x, y) => y - x,
	);
	const lines = doomed.map((at) => bareLine(rows[at] ?? ""));
	const preview = deletePreview(ctx, args, lines, lines);
	if (preview) {
		return preview;
	}
	for (const at of doomed) {
		rows.splice(at, 1);
	}
	const tx = new Tx();
	setNoteRows(tx, note, rows);
	await commit(ctx, tx, {
		summary: `removed lines ${summaryNames(lines)} from ${quote(note.title)}`,
	});
	return {
		deleted: lines.length,
		from: note.title,
		hint: UNDO_HINT,
		lines,
		type: "note",
	};
}

/** The preview of a delete: for a dry run, or for deleting more than BULK_DELETE. */
function deletePreview(
	ctx: CallContext,
	args: Record<string, unknown>,
	targets: string[],
	sample: (string | undefined)[],
): Preview | undefined {
	return gate(
		ctx,
		args,
		targets,
		{
			count: targets.length,
			hint: UNDO_HINT,
			sample: sample.slice(0, SAMPLE_SIZE),
			would: "delete",
		},
		{ over: BULK_DELETE },
	);
}

export const keepDeleteItems = defineTool({
	description: `Delete items from a Keep list (or lines from a note). More than ${String(BULK_DELETE)} at once (or dry_run) returns a preview and confirm_token first. keep_undo brings them back.`,
	destructive: true,
	name: "keep_delete_items",
	props: {
		confirm: CONFIRM_ARG,
		dry_run: DRY_RUN_ARG,
		items: strings(),
		title: NOTE_ARG,
	},
	required: ["title", "items"],
	async run(args, ctx) {
		const target = resolve(args.title);
		if (target.type === "NOTE") {
			return deleteNoteLines(ctx, target, args.items, args);
		}
		const doomed = [...new Set(args.items.map((ref) => pick(target, ref)))];
		return deleteItems(
			ctx,
			target,
			doomed,
			args,
			summaryNames(doomed.map((i) => i.text)),
		);
	},
	write: true,
});

/**
 * Checked items that repeat another (checked or not): keeps the most recently checked of each. Repeats have the same
 * text, case and plurals aside: "2 gallons of milk" doesn't repeat "Milk".
 */
function duplicates(list: KeepNode, checked: KeepNode[]): KeepNode[] {
	const open = new Set(
		getModel()
			.itemNodes(list)
			.filter((i) => !i.checked)
			.map((i) => identity(i.text)),
	);
	const when = getActivity().checkedAt(checked);
	const seen = new Set<string>();
	return [...checked]
		.sort(descending((i) => when.get(i.id) ?? ""))
		.filter((i) => {
			const k = identity(i.text);
			const repeat = open.has(k) || seen.has(k);
			seen.add(k);
			return repeat;
		});
}

export const keepClearChecked = defineTool({
	description:
		"Delete a list's checked-off items: all, only ones checked more than older_than_days ago, or only duplicates (repeats of an " +
		`item, or of one that's on the list now). More than ${String(BULK_DELETE)} (or dry_run) returns a preview and confirm_token first. ` +
		"keep_undo brings them back.",
	destructive: true,
	name: "keep_clear_checked",
	props: {
		confirm: CONFIRM_ARG,
		dry_run: DRY_RUN_ARG,
		duplicates_only: boolean(),
		older_than_days: number(),
		title: NOTE_ARG,
	},
	required: ["title"],
	async run(args, ctx) {
		const list = needList(resolve(args.title));
		let doomed = getModel()
			.itemNodes(list)
			.filter((i) => i.checked);
		if (args.older_than_days !== undefined) {
			const cut = new Date(Date.now() - args.older_than_days * DAY_MS);
			const when = getActivity().checkedAt(doomed);
			doomed = doomed.filter((i) => isBefore(when.get(i.id), cut));
		}
		if (args.duplicates_only) {
			doomed = duplicates(list, doomed);
		}
		return deleteItems(
			ctx,
			list,
			doomed,
			args,
			`${String(doomed.length)} checked item(s)`,
		);
	},
	write: true,
});
