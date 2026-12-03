/** What a change did to each node, recorded field by field so keep_undo can put it back. */
import { asInt, EPOCH, now } from "../core/util.ts";
import {
	colorOf,
	deleted,
	type KeepNode,
	liveLabelIds,
	setTrashed,
	trashed,
} from "./nodes.ts";

/** The fields a change record keeps. */
const UNDO_FIELDS = [
	"text",
	"checked",
	"sortValue",
	"superListItemId",
	"title",
	"isArchived",
	"isPinned",
	"color",
	"labelIds",
	"trashed",
] as const;
export type ChangeRecord = Creation | Deletion | FieldChange;
/** A change made this node, with these fields. */
export interface Creation {
	absent: true;
	created: Fields;
	id: string;
}

/** A change deleted this node, which was `snap`. */
export interface Deletion {
	deleted: true;
	id: string;
	snap: KeepNode;
}

/** A change changed these fields of a node (from `fields` to `after`). */
export interface FieldChange {
	after: Fields;
	fields: Fields;
	id: string;
}

export type Fields = Partial<Record<UndoField, unknown>>;

export type UndoField = (typeof UNDO_FIELDS)[number];

/** A field's value, compared the way Keep means it (a missing color is the default one, and so on). */
export function field(n: KeepNode, f: UndoField): unknown {
	switch (f) {
		case "checked":
		case "isArchived":
		case "isPinned":
			return Boolean(n[f]);
		case "color":
			return colorOf(n);
		case "labelIds":
			return liveLabelIds(n).sort();
		case "sortValue":
			return asInt(n.sortValue);
		case "superListItemId":
		case "text":
		case "title": {
			const value = n[f];
			return value === undefined || value === "" ? null : value; // an empty text is no text
		}
		case "trashed":
			return trashed(n);
	}
}

export function setField(n: KeepNode, f: UndoField, value: unknown): void {
	if (f === "trashed") {
		setTrashed(n, Boolean(value));
	} else if (f === "labelIds") {
		const want = new Set(value as string[]);
		const refs = new Map((n.labelIds ?? []).map((l) => [l.labelId, l]));
		for (const [id, ref] of refs) {
			ref.deleted = want.has(id) ? EPOCH : now();
		}
		n.labelIds = [
			...refs.values(),
			...[...want]
				.filter((id) => !refs.has(id))
				.map((labelId) => ({ deleted: EPOCH, labelId })),
		];
	} else {
		const fields: Record<string, unknown> = n; // checked, text, title, sortValue...: any value Keep takes back
		fields[f] = value;
	}
}

export const sameValue = (a: unknown, b: unknown): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

/** The fields a record holds. */
export function fieldNames(fields: Fields): UndoField[] {
	return UNDO_FIELDS.filter((f) => f in fields);
}

export function fieldsOf(n: KeepNode, fields: readonly UndoField[]): Fields {
	return Object.fromEntries(fields.map((f) => [f, field(n, f)]));
}

/** What a change did to one node, or undefined if it only touched it (its edit time moved). */
export function recordFor(
	before: KeepNode | undefined,
	after: KeepNode,
): ChangeRecord | undefined {
	if (!before) {
		return {
			absent: true,
			created: fieldsOf(after, UNDO_FIELDS),
			id: after.id,
		};
	}
	if (deleted(after)) {
		return { deleted: true, id: after.id, snap: before };
	}
	const changed = UNDO_FIELDS.filter(
		(f) => !sameValue(field(before, f), field(after, f)),
	);
	return changed.length
		? {
				after: fieldsOf(after, changed),
				fields: fieldsOf(before, changed),
				id: after.id,
			}
		: undefined;
}
