/** Moving, reordering and editing list items. */
import type { KeepNode } from "../keep/nodes.ts";

import { KeepError } from "../core/errors.ts";
import { quote } from "../core/util.ts";
import { commit, Tx } from "../keep/changes.ts";
import { dedent, indent, moveItemToList } from "../keep/edits.ts";
import { place, regroup, renumber, reorderMinimal } from "../keep/positions.ts";
import { aisle, AISLE_ORDER } from "../match/aisles.ts";
import { byItemName } from "../match/words.ts";
import { getModel } from "../state.ts";
import { parsePosition } from "./args.ts";
import {
	boolean,
	defineTool,
	NOTE_ARG,
	oneOf,
	string,
	stringOrInteger,
	strings,
} from "./define.ts";
import { needList, pick, resolve } from "./resolve.ts";
import { listNow } from "./views.ts";

export const keepMoveItem = defineTool({
	description:
		"Move a list item to the top, the bottom or a 0-based position of its list, or to another list. Returns the list afterwards.",
	name: "keep_move_item",
	props: {
		item: string(),
		position: stringOrInteger(
			"'top', 'bottom', or a 0-based position (a number).",
		),
		title: NOTE_ARG,
		to_list: string("Move it to this list instead."),
	},
	required: ["title", "item"],
	async run(args, ctx) {
		const list = needList(resolve(args.title));
		const item = pick(list, args.item);
		const position = parsePosition(args.position);
		const tx = new Tx();
		if (args.to_list) {
			const to = needList(resolve(args.to_list));
			if (to.id === list.id) {
				throw new KeepError("to_list is the same list.");
			}
			moveItemToList(tx, { from: list, item, position, to });
			await commit(ctx, tx, {
				summary: `moved ${quote(item.text)} from ${quote(list.title)} to ${quote(to.title)}`,
			});
			return {
				from: list.title,
				moved: item.text,
				position,
				to: to.title,
				...listNow(to),
			};
		}
		tx.edit(item, { userEdited: false }).sortValue = place(tx, list, position, {
			exclude: new Set([item.id]),
			under: item.superListItemId ?? null,
		});
		regroup(tx, list);
		await commit(ctx, tx, {
			summary: `moved ${quote(item.text)} to ${String(position)} in ${quote(list.title)}`,
		});
		return { in: list.title, moved: item.text, position, ...listNow(list) };
	},
	write: true,
});

/** The unchecked top-level items in the order a sort or a partial order asks for. */
function reorderTarget(
	list: KeepNode,
	current: KeepNode[],
	sort: "aisle" | "alpha" | "reverse_alpha" | undefined,
	order: string[] | undefined,
): KeepNode[] {
	switch (sort) {
		case "aisle":
			return [...current].sort(
				(x, y) =>
					AISLE_ORDER.indexOf(aisle(x.text)) -
					AISLE_ORDER.indexOf(aisle(y.text)),
			);
		case "alpha":
			return [...current].sort((x, y) => byItemName(x.text, y.text));
		case "reverse_alpha":
			return [...current].sort((x, y) => byItemName(y.text, x.text));
		case undefined:
			break;
	}
	const first: KeepNode[] = [];
	for (const ref of order ?? []) {
		const item = pick(list, ref, { checked: false });
		if (item.superListItemId) {
			throw new KeepError(
				`${quote(item.text)} is a sub-item; order the items it sits under.`,
			);
		}
		if (!first.includes(item)) {
			first.push(item);
		}
	}
	if (!first.length) {
		throw new KeepError(
			"Give order (items in the order wanted, first = top) or sort (alpha, reverse_alpha, aisle).",
		);
	}
	return [...first, ...current.filter((i) => !first.includes(i))];
}

export const keepReorder = defineTool({
	description:
		"Reorder a Keep list's unchecked items: give items in the order wanted (the rest keep their order after them), or sort " +
		"alpha or reverse_alpha (by item name, amounts aside: '2 dozen eggs' sorts as eggs) or aisle (store-section order).",
	name: "keep_reorder",
	props: {
		order: strings(),
		sort: oneOf(["alpha", "reverse_alpha", "aisle"]),
		title: NOTE_ARG,
	},
	required: ["title"],
	async run(args, ctx) {
		const list = needList(resolve(args.title));
		const roots = getModel().rootItems(list);
		const current = roots.filter((i) => !i.checked);
		const target = reorderTarget(list, current, args.sort, args.order);
		const tx = new Tx();
		if (!reorderMinimal(tx, roots, current, target)) {
			renumber(tx, target);
		}
		regroup(tx, list);
		const moved = tx.changed.size;
		if (moved) {
			await commit(ctx, tx, { summary: `reordered ${quote(list.title)}` });
		}
		return { in: list.title, moved_items: moved, ...listNow(list) };
	},
	write: true,
});

export const keepEditItem = defineTool({
	description:
		'Change a list item\'s text ("make the eggs 2 dozen"), or indent it under another item / dedent it.',
	name: "keep_edit_item",
	props: {
		dedent: boolean(),
		indent_under: string(),
		item: string(),
		text: string(),
		title: NOTE_ARG,
	},
	required: ["title", "item"],
	async run(args, ctx) {
		const list = needList(resolve(args.title));
		const item = pick(list, args.item);
		const tx = new Tx();
		const done: { dedented?: true; indented_under?: string; text?: string } =
			{};
		if (args.text) {
			done.text = tx.edit(item).text = args.text.trim();
		}
		if (args.indent_under) {
			done.indented_under = indent(
				tx,
				list,
				item,
				pick(list, args.indent_under),
			).text;
		}
		if (args.dedent) {
			dedent(tx, list, item);
			done.dedented = true;
		}
		if (!Object.keys(done).length) {
			throw new KeepError("Give text, indent_under or dedent.");
		}
		regroup(tx, list);
		await commit(ctx, tx, {
			summary: `edited ${quote(item.text)} in ${quote(list.title)}: ${[
				...(done.text === undefined ? [] : [`now ${quote(done.text)}`]),
				...(done.indented_under === undefined
					? []
					: [`put under ${quote(done.indented_under)}`]),
				...(done.dedented ? ["moved out a level"] : []),
			].join(", ")}`,
		});
		return { in: list.title, item: item.text, ...done, ...listNow(list) };
	},
	write: true,
});
