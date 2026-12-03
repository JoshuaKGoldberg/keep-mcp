/** How notes and items read in results, and in the history's summaries of changes. */
import {
	colorOf,
	DEFAULT_COLOR,
	type KeepNode,
	sharedWith,
} from "../keep/nodes.ts";
import { getModel } from "../state.ts";

/** How many items a change's history summary names. */
const SUMMARY_SHOWN = 20;
/** How many items a preview or a result lists by name. */
export const SAMPLE_SIZE = 15;
/** How many of a list's items a change's result shows. */
const NOW_ROWS = 30;

export const UNDO_HINT = "keep_undo brings them back";

/** A list item's text, indented for its depth, after a mark if given (a check mark, say). */
export const indented = (item: KeepNode, depth: number, mark = ""): string =>
	"  ".repeat(depth) + mark + (item.text ?? "");

/** An item in a read: its text (indented), or with `detail` its id and state too. */
export function itemView(
	item: KeepNode,
	depth: number,
	options: { detail?: boolean } = {},
): unknown {
	if (!options.detail) {
		return indented(item, depth);
	}
	return {
		id: item.id,
		text: item.text ?? "",
		...(item.checked ? { checked: true } : {}),
		...(depth ? { indent: depth } : {}),
	};
}

/** The list as it stands after a change, so the caller needn't read it again. */
export function listNow(list: KeepNode): {
	left: number;
	more?: number;
	now: string[];
} {
	const rows = getModel()
		.items(list)
		.filter(({ item }) => !item.checked)
		.map(({ depth, item }) => indented(item, depth));
	return {
		left: rows.length,
		now: rows.slice(0, NOW_ROWS),
		...(rows.length > NOW_ROWS ? { more: rows.length - NOW_ROWS } : {}),
	};
}

/** Items named in a history summary: the first SUMMARY_SHOWN of them. */
export function summaryNames(texts: (string | undefined)[]): string {
	return JSON.stringify(texts.slice(0, SUMMARY_SHOWN));
}

/** A note's settings worth mentioning (archived, pinned, color, labels, who it's shared with), added to out. */
export function withMeta(
	n: KeepNode,
	out: Record<string, unknown>,
	options: { sharing?: boolean } = {},
): Record<string, unknown> {
	const labels = getModel().noteLabels(n);
	const shared = options.sharing === false ? [] : sharedWith(n);
	return {
		...out,
		...(n.isArchived ? { archived: true } : {}),
		...(n.isPinned ? { pinned: true } : {}),
		...(colorOf(n) !== DEFAULT_COLOR
			? { color: colorOf(n).toLowerCase() }
			: {}),
		...(labels.length ? { labels } : {}),
		...(shared.length ? { shared_with: shared } : {}),
	};
}
