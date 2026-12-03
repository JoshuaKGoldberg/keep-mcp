import {
	asInt,
	EPOCH,
	newId,
	newLabelId,
	now,
	randomTenDigits,
} from "../core/util.ts";

/** The kinds Keep's API stamps on what it sends. */
const NODE_KIND = "notes#node";
const ANNOTATIONS_KIND = "notes#annotationsGroup";
export const TIMESTAMPS_KIND = "notes#timestamps";

/** Keep's name for a note with no color of its own. */
export const DEFAULT_COLOR = "DEFAULT";
/** The sortValue a note's one text item gets (any value works; Keep's apps use one like it). */
export const NOTE_TEXT_SORT = 1_000_000_000;
/** Where the items of a new list start, counting down. */
export const FIRST_ITEM_SORT = 2_000_000_000;
/** The fields every node is sent with. */
const WIRE_FIELDS = [
	"id",
	"kind",
	"type",
	"parentId",
	"sortValue",
	"serverId",
	"timestamps",
	"nodeSettings",
	"annotationsGroup",
] as const;

/** A Keep node as the sync API sends it (Android-client format), plus whatever else Google includes. */
/** One of a note's annotations: a link's preview (webLink), or Keep's own tags (topicCategory, taskAssist). */
export interface Annotation {
	[other: string]: unknown;
	deleted?: string;
	webLink?: unknown;
}

export interface KeepNode {
	[extra: string]: unknown;
	annotationsGroup?: { annotations?: Annotation[]; kind?: string };
	checked?: boolean;
	color?: string;
	id: string;
	isArchived?: boolean;
	isPinned?: boolean;
	kind?: string;
	labelIds?: LabelRef[];
	nodeSettings?: Record<string, unknown>;
	parentId?: string;
	parentServerId?: null | string;
	roleInfo?: RoleInfo[];
	serverId?: string;
	/** A one-time add/remove-people request; never kept in the model (see Model). */
	shareRequests?: { email: string; type: string }[];
	sortValue?: number | string;
	superListItemId?: null | string;
	text?: string;
	timestamps?: Timestamps;
	title?: string;
	type?: "LIST" | "LIST_ITEM" | "NOTE";
}

export interface Label {
	[extra: string]: unknown;
	lastMerged?: string;
	mainId: string;
	name?: string;
	timestamps?: Timestamps;
}

export interface LabelRef {
	deleted?: string;
	labelId: string;
}

export interface RoleInfo {
	email?: string;
	role?: string;
}

export interface Timestamps {
	created?: string;
	deleted?: string;
	kind?: string;
	trashed?: string;
	updated?: string;
	userEdited?: string;
}

export const sortOf = (n: KeepNode): number => asInt(n.sortValue);

/** Whether a list item is checked off. */
export function isChecked(item: KeepNode): boolean {
	return Boolean(item.checked);
}

/** How labels are told apart by name: case and surrounding spaces aside. */
export const labelKey = (name: string | undefined): string =>
	(name ?? "").trim().toLowerCase();

/** A note's color, DEFAULT_COLOR if it has none. */
export const colorOf = (n: KeepNode): string => n.color ?? DEFAULT_COLOR;
/** Keep's order: the highest sortValue first. */
export const bySortDesc = (a: KeepNode, b: KeepNode): number =>
	sortOf(b) - sortOf(a);

export interface NewItem {
	checked?: boolean;
	sort: number;
	text: string;
	/** The item it's a sub-item of. */
	under?: null | string;
}

/** Deleted, or a tombstone: Google sends a deleted node back as just its id, serverId and timestamps. */
export function deleted(n: KeepNode | Label): boolean {
	if (!("type" in n) && !("mainId" in n)) {
		return true;
	}
	return !isEpoch(n.timestamps?.deleted);
}

/** How to name a node in a message: its text, else its title, else its id. */
export function displayName(n: {
	id: string;
	text?: unknown;
	title?: unknown;
}): string {
	for (const value of [n.text, n.title]) {
		if (typeof value === "string" && value.length) {
			return value;
		}
	}
	return n.id;
}

/** Everyone a note is shared with, owner included. */
export function emailsWithAccess(n: KeepNode): Set<string> {
	return new Set(
		(n.roleInfo ?? [])
			.map((r) => r.email)
			.filter((e): e is string => Boolean(e)),
	);
}

/**
 * Whether a note holds more than text: images, drawings, recordings (non-item children) or links (webLink
 * annotations). Keep also annotates notes on its own (topicCategory, taskAssist), which converting loses nothing of.
 */
export function hasAttachments(n: KeepNode, children: KeepNode[]): boolean {
	return (
		children.some((c) => c.type !== "LIST_ITEM") ||
		(n.annotationsGroup?.annotations ?? []).some(
			(a) => a.webLink !== undefined && isEpoch(a.deleted),
		)
	);
}

/** The ids of a node's labels that are on it now (removed ones stay listed with a deleted time). */
export function liveLabelIds(n: KeepNode): string[] {
	return (n.labelIds ?? [])
		.filter((l) => isEpoch(l.deleted))
		.map((l) => l.labelId);
}

/** A new list item (or a note's text item), before it's sent. */
export function newItemNode(parent: KeepNode, item: NewItem): KeepNode {
	return {
		annotationsGroup: { kind: ANNOTATIONS_KIND },
		checked: item.checked ?? false,
		id: newId(),
		kind: NODE_KIND,
		nodeSettings: defaultSettings(),
		parentId: parent.id,
		parentServerId: parent.serverId ?? null,
		sortValue: item.sort,
		superListItemId: item.under ?? null,
		text: item.text,
		timestamps: newTimestamps(),
		type: "LIST_ITEM",
	};
}

/** A new label, before it's sent. */
export function newLabel(name: string): Label {
	const timestamps = newTimestamps();
	delete timestamps.trashed; // labels can't be trashed
	return { lastMerged: EPOCH, mainId: newLabelId(), name, timestamps };
}

export function newTimestamps(): Timestamps {
	const t = now();
	return {
		created: t,
		kind: TIMESTAMPS_KIND,
		trashed: EPOCH,
		updated: t,
		userEdited: t,
	};
}

/** A new note or list, before it's sent. */
export function newTopNode(
	fields: Pick<
		KeepNode,
		| "color"
		| "isArchived"
		| "isPinned"
		| "labelIds"
		| "nodeSettings"
		| "sortValue"
		| "title"
	> & { type: "LIST" | "NOTE" },
): KeepNode {
	return {
		annotationsGroup: { kind: ANNOTATIONS_KIND },
		color: fields.color ?? DEFAULT_COLOR,
		id: newId(),
		isArchived: fields.isArchived ?? false,
		isPinned: fields.isPinned ?? false,
		kind: NODE_KIND,
		labelIds: fields.labelIds,
		nodeSettings: fields.nodeSettings ?? defaultSettings(),
		parentId: "root",
		sortValue: fields.sortValue,
		text: "",
		timestamps: newTimestamps(),
		title: fields.title ?? "",
		type: fields.type,
	};
}

/** A sortValue for a node with nothing to sit next to (Keep's clients pick one at random, too). */
export function randomSort(): number {
	return randomTenDigits();
}

export function setTrashed(n: KeepNode, value: boolean): void {
	(n.timestamps ??= {}).trashed = value ? now() : EPOCH;
}

/** The people a note is shared with, not counting its owner, in Keep's order. */
export function sharedWith(n: KeepNode): string[] {
	return (n.roleInfo ?? [])
		.filter((r) => r.role !== "O" && r.email)
		.map((r) => r.email ?? "");
}

export function trashed(n: KeepNode): boolean {
	return !isEpoch(n.timestamps?.trashed);
}

/** A node as Keep's Android client sends it (the fields gkeepapi sends), whatever else the server gave us. */
export function wire(n: KeepNode): Record<string, unknown> {
	const out: Record<string, unknown> = Object.fromEntries(
		WIRE_FIELDS.filter((k) => k in n).map((k) => [k, n[k]]),
	);
	out.kind = NODE_KIND;
	out.text = n.text ?? "";
	out.sortValue ??= randomSort();
	out.nodeSettings ??= defaultSettings();
	out.annotationsGroup ??= { kind: ANNOTATIONS_KIND };
	if (n.type === "LIST_ITEM") {
		out.parentServerId = n.parentServerId ?? null;
		out.superListItemId = n.superListItemId ?? null;
		out.checked = isChecked(n);
		return out;
	}
	out.color = colorOf(n);
	out.isArchived = Boolean(n.isArchived);
	out.isPinned = Boolean(n.isPinned);
	out.title = n.title ?? "";
	if (n.labelIds?.length) {
		out.labelIds = n.labelIds;
	}
	// Sharing as gkeepapi sends it: the current collaborators (from roleInfo), plus any add/remove requests.
	out.collaborators = (n.roleInfo ?? [])
		.filter((r) => r.email && r.role)
		.map((r) => ({ auxiliary_type: "None", email: r.email, role: r.role }));
	if (n.shareRequests?.length) {
		out.shareRequests = n.shareRequests;
	}
	return out;
}

function defaultSettings(): Record<string, unknown> {
	return {
		checkedListItemsPolicy: "GRAVEYARD",
		graveyardState: "COLLAPSED",
		newListItemPlacement: "BOTTOM",
	};
}

function isEpoch(time: string | undefined): boolean {
	return !time || time.startsWith("1970");
}
