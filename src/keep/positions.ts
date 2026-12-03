import type { Tx } from "./changes.ts";

import { getModel } from "../state.ts";
import {
	bySortDesc,
	deleted,
	type KeepNode,
	randomSort,
	sortOf,
} from "./nodes.ts";

/**
 * Keep orders a list's items by sortValue, highest first (sub-items under their item, in the same order). New
 * values are spaced this far apart, so later inserts usually fit between two neighbours without renumbering.
 */
export const STEP = 10_000;

export type Position = "bottom" | "top" | number;

interface Family {
	item: KeepNode;
	subs: KeepNode[];
}

type Slot = { idx: number; order: KeepNode[] } | { sort: number };

/** The indexes of a longest strictly increasing subsequence of seq (patience sorting). */
export function longestIncreasing(seq: number[]): number[] {
	const tails: { at: number; value: number }[] = []; // the smallest tail of each run length so far
	const previous = new Map<number, number>();
	for (const [x, value] of seq.entries()) {
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if ((tails[mid]?.value ?? Infinity) < value) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}
		const before = tails[lo - 1];
		if (before) {
			previous.set(x, before.at);
		}
		tails[lo] = { at: x, value };
	}
	const out: number[] = [];
	for (let x = tails.at(-1)?.at; x !== undefined; x = previous.get(x)) {
		out.unshift(x);
	}
	return out;
}

/** A sortValue for an item at `position` among its siblings, renumbering them through tx when there's no room. */
export function place(
	tx: Tx,
	list: KeepNode,
	position: Position,
	options: { exclude?: Set<string>; under?: null | string } = {},
): number {
	const slot = slotFor(
		list,
		position,
		options.under ?? null,
		options.exclude ?? new Set(),
	);
	if ("sort" in slot) {
		return slot.sort;
	}
	const top = renumber(tx, slot.order);
	// halfway between the renumbered items at idx - 1 and idx
	return top - (slot.idx - 1) * STEP - STEP / 2;
}

/** Where new items go when the caller didn't say: the list's own setting. */
export function placement(
	list: KeepNode,
	position: "bottom" | "top" | undefined,
): "bottom" | "top" {
	return (
		position ??
		(list.nodeSettings?.newListItemPlacement === "TOP" ? "top" : "bottom")
	);
}

/**
 * Keep each item's sub-items right under it in sortValue order too (between it and the next item), the way Keep's
 * own apps place them, so a client that orders by sortValue alone shows the same list.
 */
export function regroup(tx: Tx, list: KeepNode): void {
	const families = familiesAfter(tx, list);
	let crowded = false;
	for (const [x, { item, subs }] of families.entries()) {
		const next = families[x + 1];
		const hi = sortOf(item);
		const lo = next ? sortOf(next.item) : hi - STEP * (subs.length + 1);
		if (!subs.length || subs.every((s) => lo < sortOf(s) && sortOf(s) < hi)) {
			continue;
		}
		if (!spreadBetween(tx, subs, hi, lo)) {
			crowded = true;
		}
	}
	if (crowded) {
		spaceOut(tx, families);
	}
}

/** Give items fresh, evenly spaced sortValues in this order (first = top). Returns the top value. */
export function renumber(tx: Tx, ordered: KeepNode[]): number {
	const top = Math.max(...ordered.map(sortOf)) + STEP * (ordered.length + 1);
	ordered.forEach((item, n) => {
		tx.edit(item, { userEdited: false }).sortValue = top - n * STEP;
	});
	return top;
}

/**
 * Give new sortValues only to the items outside the longest run already in the target order: the ones that move,
 * each run of them spaced out between its kept neighbours (or the ends). False if there isn't room somewhere
 * (then the caller renumbers).
 */
export function reorderMinimal(
	tx: Tx,
	roots: KeepNode[],
	current: KeepNode[],
	target: KeepNode[],
): boolean {
	const position = new Map(target.map((item, x) => [item.id, x]));
	const kept = new Set(
		longestIncreasing(current.map((item) => position.get(item.id) ?? 0)).map(
			(x) => current[x]?.id,
		),
	);
	const sorts = roots.length ? roots.map(sortOf) : [0];
	const top = Math.max(...sorts);
	const bottom = Math.min(...sorts);
	let run: KeepNode[] = [];
	let above: KeepNode | undefined;
	for (const item of [...target, undefined]) {
		if (item && !kept.has(item.id)) {
			run.push(item);
			continue;
		}
		if (run.length) {
			const hi = above ? sortOf(above) : top + STEP * (run.length + 1);
			const lo = item ? sortOf(item) : bottom - STEP * (run.length + 1);
			if (!spreadBetween(tx, run, hi, lo)) {
				return false;
			}
			run = [];
		}
		above = item;
	}
	return true;
}

/**
 * A sortValue just below an item and its sub-items, for an item dedented out of it. When the next top-level item
 * leaves no room (or ties), the list is renumbered and regroup() puts the sub-items back in between.
 */
export function sortBelowFamily(
	tx: Tx,
	list: KeepNode,
	parent: KeepNode,
	exclude: Set<string>,
): number {
	const current = (n: KeepNode) => sortOf(tx.view(n));
	const subs = getModel()
		.subItems(list, parent)
		.filter((s) => !exclude.has(s.id));
	const floor = Math.min(current(parent), ...subs.map(current));
	const roots = getModel()
		.rootItems(list)
		.filter((r) => !exclude.has(r.id));
	const next = roots[roots.findIndex((r) => r.id === parent.id) + 1];
	const ceiling = next ? current(next) : floor - 2 * STEP;
	if (floor - ceiling >= 2) {
		return Math.floor((floor + ceiling) / 2);
	}
	renumber(tx, roots);
	return current(parent) - STEP / 2;
}

/** A list's items as they'll be once tx is sent, grouped into top-level items and their sub-items, in sort order. */
function familiesAfter(tx: Tx, list: KeepNode): Family[] {
	const kids = new Map(
		getModel()
			.childrenOf(list.id)
			.map((k) => [k.id, tx.view(k)]),
	);
	for (const [id, n] of tx.changed) {
		if (n.parentId === list.id && n.type === "LIST_ITEM") {
			kids.set(id, n);
		}
	}
	const live = [...kids.values()].filter((k) => !deleted(k));
	const ids = new Set(live.map((k) => k.id));
	return live
		.filter((k) => !ids.has(k.superListItemId ?? ""))
		.sort(bySortDesc)
		.map((item) => ({
			item,
			subs: live.filter((k) => k.superListItemId === item.id).sort(bySortDesc),
		}));
}

/**
 * Where an item goes among its siblings (the list's top-level items, or the sub-items of `under`): a sortValue at
 * the top, the bottom, or index N of the unchecked ones; or, when two neighbours have no room between them, the
 * order to renumber and the index to put it at.
 */
function slotFor(
	list: KeepNode,
	position: Position,
	under: null | string,
	exclude: Set<string>,
): Slot {
	const siblings = getModel()
		.items(list)
		.filter(
			({ depth, item }) =>
				!exclude.has(item.id) &&
				(under ? item.superListItemId === under : depth === 0),
		)
		.map(({ item }) => item);
	if (!siblings.length) {
		return { sort: randomSort() };
	}
	const sorts = siblings.map(sortOf);
	if (position === "bottom") {
		return { sort: Math.min(...sorts) - STEP };
	}
	if (position === "top" || position <= 0) {
		return { sort: Math.max(...sorts) + STEP };
	}
	const open = siblings.filter((i) => !i.checked);
	if (position >= open.length) {
		return {
			sort: Math.min(...(open.length ? open.map(sortOf) : sorts)) - STEP,
		};
	}
	const above = open[position - 1];
	const below = open[position];
	if (above && below && sortOf(above) - sortOf(below) >= 2) {
		return { sort: Math.floor((sortOf(above) + sortOf(below)) / 2) };
	}
	return { idx: position, order: open };
}

/** Renumber a whole list, items STEP apart and each item's sub-items evenly between it and the next. */
function spaceOut(tx: Tx, families: Family[]): void {
	const top = renumber(
		tx,
		families.map((f) => f.item),
	);
	families.forEach(({ subs }, x) => {
		spreadBetween(tx, subs, top - x * STEP, top - (x + 1) * STEP);
	});
}

/**
 * Give items sortValues evenly spaced strictly between hi and lo, in order (a move, not an edit by the user). False, and
 * nothing changed, if there isn't room.
 */
function spreadBetween(
	tx: Tx,
	items: KeepNode[],
	hi: number,
	lo: number,
): boolean {
	if (hi - lo <= items.length + 1) {
		return false;
	}
	const step = Math.floor((hi - lo) / (items.length + 1));
	items.forEach((item, x) => {
		tx.edit(item, { userEdited: false }).sortValue = hi - (x + 1) * step;
	});
	return true;
}
