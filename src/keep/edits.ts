/**
 * Edits that follow Keep's own rules: one level of sub-items, which move and check with their item; a note's text
 * lives in one item; labels are made as they're used.
 */
import type { Tx } from "./changes.ts";

import { KeepError } from "../core/errors.ts";
import { EPOCH, now, quote } from "../core/util.ts";
import { getModel } from "../state.ts";
import {
	bySortDesc,
	isChecked,
	type KeepNode,
	type Label,
	labelKey,
	liveLabelIds,
	newLabel,
	NOTE_TEXT_SORT,
	sortOf,
	TIMESTAMPS_KIND,
} from "./nodes.ts";
import { place, type Position, regroup, sortBelowFamily } from "./positions.ts";

/** Keep's share request types: add a writer, remove someone. */
const SHARE_ADD = "WR";
const SHARE_REMOVE = "RM";

/**
 * Keep has one level of sub-items: refuse to put `item` (one with sub-items of its own) under anything, or anything
 * under `under` when it's a sub-item itself (or the item itself).
 */
export function assertCanNest(
	list: KeepNode,
	item: KeepNode | undefined,
	under?: KeepNode,
): void {
	if (under && (under.superListItemId || under.id === item?.id)) {
		throw new KeepError(
			`Keep has one level of sub-items: ${quote(under.text)} ${under.id === item?.id ? "is the same item" : "is itself a sub-item"}. Use a top-level item.`,
		);
	}
	if (item && getModel().subItems(list, item).length) {
		throw new KeepError(
			`${quote(item.text)} has sub-items of its own, so it can't go under another item (Keep has one level of sub-items).`,
		);
	}
}

/** Make a sub-item a top-level item again, just below its old item's family. */
export function dedent(tx: Tx, list: KeepNode, item: KeepNode): void {
	if (!item.superListItemId) {
		throw new KeepError(`${quote(item.text)} isn't indented.`);
	}
	const parent = getModel().nodes.get(item.superListItemId);
	const edited = tx.edit(item);
	edited.superListItemId = null;
	edited.sortValue = parent
		? sortBelowFamily(tx, list, parent, new Set([item.id]))
		: place(tx, list, "bottom", { exclude: new Set([item.id]) });
}

/** Delete a label in this change (the notes it's on stay). */
export function deleteLabel(tx: Tx, label: Label): void {
	withLabelChanged(tx, label, { deleted: true });
}

/** Put an item under another top-level item (at the bottom of its sub-items); returns that item. */
export function indent(
	tx: Tx,
	list: KeepNode,
	item: KeepNode,
	under: KeepNode,
): KeepNode {
	assertCanNest(list, item, under);
	const edited = tx.edit(item);
	edited.superListItemId = under.id;
	edited.sortValue = place(tx, list, "bottom", {
		exclude: new Set([item.id]),
		under: under.id,
	});
	if (!item.checked) {
		openParent(tx, under);
	}
	return under;
}

/** The names of a note's labels as the change will leave them (labels it makes included). */
export function labelNames(tx: Tx, note: KeepNode): string[] {
	const names = new Map(labelList(tx).map((l) => [l.mainId, l.name]));
	return liveLabelIds(tx.view(note)).flatMap((id) => names.get(id) ?? []);
}

/** Keep can't move an item between lists: make it (and its sub-items) there, then delete it here. */
export function moveItemToList(
	tx: Tx,
	move: { from: KeepNode; item: KeepNode; position: Position; to: KeepNode },
): void {
	const { from, item, position, to } = move;
	const copy = tx.makeItem(to, {
		checked: isChecked(item),
		sort: place(tx, to, position),
		text: item.text ?? "",
	});
	for (const sub of getModel().subItems(from, item).sort(bySortDesc)) {
		tx.makeItem(to, {
			checked: isChecked(sub),
			sort: sortOf(sub),
			text: sub.text ?? "",
			under: copy.id,
		});
		tx.delete(sub);
	}
	tx.delete(item);
	regroup(tx, to);
}

/** Rename a label in this change. */
export function renameLabel(tx: Tx, label: Label, name: string): void {
	withLabelChanged(tx, label, { name });
}

/** Ask Keep to share a note with people, or stop sharing it with them. */
export function requestSharing(
	tx: Tx,
	note: KeepNode,
	change: { add: string[]; remove: string[] },
): void {
	tx.edit(note).shareRequests = [
		...change.add.map((email) => ({ email, type: SHARE_ADD })),
		...change.remove.map((email) => ({ email, type: SHARE_REMOVE })),
	];
}

/**
 * Check or uncheck an item the way Keep does: its sub-items go with it, and a checked item can't stay over an
 * unchecked one, so unchecking a sub-item that stays under its item unchecks that item too. Returns the edited item.
 */
export function setChecked(
	tx: Tx,
	list: KeepNode,
	item: KeepNode,
	checked: boolean,
	options: { staysUnder?: boolean } = {},
): KeepNode {
	const edited = tx.edit(item);
	edited.checked = checked;
	for (const sub of getModel().subItems(list, item)) {
		if (isChecked(sub) !== checked) {
			tx.edit(sub).checked = checked;
		}
	}
	if (!checked && (options.staysUnder ?? true)) {
		openParent(tx, getModel().nodes.get(item.superListItemId ?? ""));
	}
	return edited;
}

/** Add and remove labels on a note, making labels that don't exist yet (the change sends them too). */
export function setLabels(
	tx: Tx,
	note: KeepNode,
	change: { add?: string[]; remove?: string[] },
): void {
	if (!change.add?.length && !change.remove?.length) {
		return;
	}
	const byName = getModel().labelsByName();
	const made: Label[] = [];
	const refs = (tx.edit(note).labelIds ??= []);
	for (const raw of change.add ?? []) {
		const name = raw.trim();
		let label = byName.get(labelKey(name));
		if (!label) {
			label = newLabel(name);
			byName.set(labelKey(name), label);
			made.push(label);
		}
		const id = label.mainId;
		const ref = refs.find((r) => r.labelId === id);
		if (ref) {
			ref.deleted = EPOCH;
		} else {
			refs.push({ deleted: EPOCH, labelId: id });
		}
	}
	for (const name of change.remove ?? []) {
		const label = byName.get(labelKey(name));
		if (!label) {
			throw new KeepError(`No label ${quote(name)}.`);
		}
		for (const ref of refs.filter((r) => r.labelId === label.mainId)) {
			ref.deleted = now();
		}
	}
	if (made.length) {
		tx.labels = [...labelList(tx), ...made];
	}
}

/** Replace a note's text with these lines. */
export function setNoteRows(tx: Tx, note: KeepNode, rows: string[]): void {
	setNoteText(tx, note, rows.join("\n"));
}

/** Replace a note's text (Keep keeps it in the note's one child item). */
export function setNoteText(tx: Tx, note: KeepNode, text: string): void {
	const textItem = getModel().textNode(note);
	if (textItem) {
		tx.edit(textItem).text = text;
	} else {
		tx.makeItem(note, { sort: NOTE_TEXT_SORT, text });
	}
}

/** The labels as the change will leave them. */
function labelList(tx: Tx): Label[] {
	return tx.labels ?? [...getModel().labels.values()];
}

/** Uncheck the item an unchecked item sits under, if it's checked (Keep won't keep it so). */
function openParent(tx: Tx, parent: KeepNode | undefined): void {
	if (parent?.checked) {
		tx.edit(parent).checked = false;
	}
}

/** Change one label in the list the change sends (rename it, or delete it when `deleted`). */
function withLabelChanged(
	tx: Tx,
	label: Label,
	change: { deleted?: boolean; name?: string },
): void {
	const changed = structuredClone(label);
	const t = now();
	changed.timestamps = {
		kind: TIMESTAMPS_KIND,
		...changed.timestamps,
		updated: t,
	};
	if (change.name !== undefined) {
		changed.name = change.name;
	}
	if (change.deleted) {
		changed.timestamps.deleted = t;
	}
	tx.labels = labelList(tx).map((l) =>
		l.mainId === label.mainId ? changed : l,
	);
}
