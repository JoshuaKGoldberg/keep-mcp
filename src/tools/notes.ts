/** Whole-note tools: keep_create, keep_update_note, keep_convert, keep_labels, keep_share and keep_empty_trash. */
import type { CallContext } from "../core/context.ts";

import { KeepError } from "../core/errors.ts";
import { byCodePoint, quote } from "../core/util.ts";
import { commit, Tx } from "../keep/changes.ts";
import {
	deleteLabel,
	labelNames,
	renameLabel,
	requestSharing,
	setLabels,
	setNoteText,
} from "../keep/edits.ts";
import {
	FIRST_ITEM_SORT,
	hasAttachments,
	type KeepNode,
	labelKey,
	liveLabelIds,
	newTopNode,
	NOTE_TEXT_SORT,
	randomSort,
	setTrashed,
	sharedWith,
	sortOf,
	trashed,
} from "../keep/nodes.ts";
import { STEP } from "../keep/positions.ts";
import { bareLine, CHECK_MARK, isDone } from "../match/noteLines.ts";
import { sameTitle } from "../match/words.ts";
import { getModel } from "../state.ts";
import { colorValue } from "./args.ts";
import {
	boolean,
	defineTool,
	MAX_NOTE_CHARS,
	NOTE_ARG,
	noteText,
	oneOf,
	type Result,
	string,
	strings,
} from "./define.ts";
import { CONFIRM_ARG, gate } from "./gate.ts";
import { resolve, summarize } from "./resolve.ts";
import { indented, SAMPLE_SIZE, withMeta } from "./views.ts";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const keepCreate = defineTool({
	description:
		"Create a Keep note (body) or checklist (items), optionally titled, pinned, colored and labeled.",
	name: "keep_create",
	props: {
		allow_duplicate_title: boolean(
			"Only if the user wants a second note with an existing title.",
		),
		body: noteText(),
		color: string(),
		items: strings(),
		labels: strings(),
		pinned: boolean(),
		title: string(),
	},
	async run(args, ctx) {
		const model = getModel();
		const title = args.title?.trim() ?? "";
		const items = args.items?.map((i) => i.trim());
		if (args.body && items) {
			throw new KeepError(
				"Give a body (a note) or items (a checklist), not both.",
			);
		}
		const twin = title && model.top().find((n) => sameTitle(n.title, title));
		if (twin && !args.allow_duplicate_title) {
			throw new KeepError(
				`A note titled ${quote(title)} already exists (${JSON.stringify(summarize(twin))}); use keep_append, or pass allow_duplicate_title: true if the user wants a second one.`,
			);
		}
		const tops = model.top().map(sortOf);
		const tx = new Tx();
		const node = tx.make(
			newTopNode({
				color: args.color ? colorValue(args.color) : undefined,
				isPinned: args.pinned,
				sortValue: tops.length ? Math.max(...tops) + STEP : randomSort(),
				title,
				type: items ? "LIST" : "NOTE",
			}),
		);
		setLabels(tx, node, { add: args.labels });
		if (items) {
			items.forEach((text, x) =>
				tx.makeItem(node, { sort: FIRST_ITEM_SORT - x * STEP, text }),
			);
		} else {
			tx.makeItem(node, { sort: NOTE_TEXT_SORT, text: args.body ?? "" });
		}
		await commit(ctx, tx, {
			summary: `created ${items ? "list" : "note"} ${quote(title)}`,
		});
		const content = items
			? { items, type: "list" }
			: { text: args.body ?? "", type: "note" };
		return withMeta(model.nodes.get(node.id) ?? node, {
			id: node.id,
			title,
			...content,
		});
	},
	write: true,
});

/** What keep_update_note changed, as its result says. */
interface NoteChanges {
	archived?: boolean;
	color?: string;
	labels?: string[];
	new_title?: string;
	pinned?: boolean;
	replaced?: number;
	text?: "replaced";
	trashed?: boolean;
}

/** keep_update_note's changes in words, for keep_history ("trashed", "renamed to 'Groceries'", "pinned"). */
function describeChanges(done: NoteChanges): string {
	const flag = (on: boolean | undefined, yes: string, no: string) =>
		on === undefined ? [] : [on ? yes : no];
	return [
		...(done.new_title === undefined
			? []
			: [
					done.new_title
						? `renamed to ${quote(done.new_title)}`
						: "title cleared",
				]),
		...flag(done.trashed, "trashed", "restored from the trash"),
		...flag(done.archived, "archived", "unarchived"),
		...flag(done.pinned, "pinned", "unpinned"),
		...(done.color ? [`colored ${done.color}`] : []),
		...(done.labels
			? [
					done.labels.length
						? `labels now ${done.labels.map(quote).join(", ")}`
						: "labels cleared",
				]
			: []),
		...(done.text ? ["text replaced"] : []),
		...(done.replaced === undefined
			? []
			: [
					`${String(done.replaced)} replacement${done.replaced === 1 ? "" : "s"}`,
				]),
	].join(", ");
}

/** A note's new text from `text`, or `find` replaced everywhere; with the change made, for the result. */
function editedText(
	note: KeepNode,
	args: { find?: string; replace?: string; text?: string },
): { change: NoteChanges; text: string } {
	if (note.type !== "NOTE") {
		throw new KeepError(
			"text, find and replace are for notes; lists change through the item tools.",
		);
	}
	if (args.find === undefined) {
		return { change: { text: "replaced" }, text: args.text ?? "" };
	}
	if (args.replace === undefined) {
		throw new KeepError("find needs replace.");
	}
	const old = getModel().noteText(note);
	const count = old.split(args.find).length - 1;
	if (!count) {
		throw new KeepError(`${quote(args.find)} isn't in the note.`);
	}
	const text = old.split(args.find).join(args.replace);
	if (text.length > MAX_NOTE_CHARS) {
		throw new KeepError(
			`The note would be over ${String(MAX_NOTE_CHARS)} characters.`,
		);
	}
	return { change: { replaced: count }, text };
}

/**
 * keep_update_note's arguments without a blank text or new_title sent alongside other changes: clients send "" for
 * arguments they mean to leave out, so a blank one only clears the note's text (or title) when it's the one change
 * asked for.
 */
function withoutStrayBlanks<A extends { new_title?: string; text?: string }>(
	args: A,
): A {
	const changes = Object.keys(args).filter(
		(k) => k !== "title" && k !== "confirm",
	);
	if (changes.length < 2) {
		return args;
	}
	const blank = (value: string | undefined) =>
		value !== undefined && !value.trim();
	const { new_title, text, ...rest } = args;
	return {
		...rest,
		...(blank(new_title) ? {} : { new_title }),
		...(blank(text) ? {} : { text }),
	} as A;
}

export const keepUpdateNote = defineTool({
	description:
		"Change a Keep note or list: rename, pin, archive, trash (trashed: false restores from the trash), color, add/remove labels " +
		"(new ones are created), or edit a note's text: text replaces the WHOLE note (to add lines use keep_append), find/replace " +
		"changes every occurrence. Trashing or archiving a shared note needs a confirm_token, since it affects the people it's shared with.",
	destructive: true,
	name: "keep_update_note",
	props: {
		add_labels: strings(),
		archived: boolean(),
		color: string(),
		confirm: CONFIRM_ARG,
		find: string(),
		new_title: string("A blank one clears the title.", { allowBlank: true }),
		pinned: boolean(),
		remove_labels: strings(),
		replace: string("What find becomes (blank deletes it).", {
			allowBlank: true,
		}),
		text: noteText({ allowBlank: true }),
		title: NOTE_ARG,
		trashed: boolean(),
	},
	required: ["title"],
	async run(raw, ctx) {
		const args = withoutStrayBlanks(raw);
		const note = resolve(args.title, { restoring: args.trashed === false });
		const others = sharedWith(note);
		if (others.length && (args.trashed === true || args.archived === true)) {
			const preview = gate(ctx, args, [note.id], {
				shared_with: others,
				title: note.title,
				would: args.trashed ? "trash" : "archive",
			});
			if (preview) {
				return preview;
			}
		}
		const tx = new Tx();
		const edited = tx.edit(note);
		const done: NoteChanges = {};
		if (args.new_title !== undefined) {
			done.new_title = edited.title = args.new_title.trim();
		}
		if (args.pinned !== undefined) {
			edited.isPinned = args.pinned;
		}
		if (args.archived !== undefined) {
			done.archived = edited.isArchived = args.archived;
			if (args.archived) {
				edited.isPinned = false; // Keep unpins what it archives
			}
		}
		if (args.pinned !== undefined || args.archived) {
			done.pinned = Boolean(edited.isPinned);
		}
		let hint: string | undefined;
		if (args.trashed !== undefined && args.trashed !== trashed(note)) {
			setTrashed(edited, args.trashed);
			done.trashed = args.trashed;
		} else if (args.trashed !== undefined) {
			hint = `${quote(note.title)} ${args.trashed ? "was already" : "isn't"} in the trash.`;
		}
		if (args.color) {
			const color = colorValue(args.color);
			edited.color = color;
			done.color = color.toLowerCase();
		}
		setLabels(tx, note, { add: args.add_labels, remove: args.remove_labels });
		if (args.add_labels || args.remove_labels) {
			done.labels = labelNames(tx, note);
		}
		if (args.text !== undefined || args.find !== undefined) {
			const { change, text } = editedText(note, args);
			Object.assign(done, change);
			setNoteText(tx, edited, text);
		}
		if (!Object.keys(done).length) {
			if (hint) {
				return { hint, title: note.title };
			}
			throw new KeepError(
				"Nothing to change: give new_title, pinned, archived, trashed, color, add_labels, remove_labels, text, or find/replace.",
			);
		}
		await commit(ctx, tx, {
			summary: `updated ${quote(note.title)}: ${describeChanges(done)}`,
		});
		return { title: edited.title, ...done, ...(hint ? { hint } : {}) };
	},
	write: true,
});

/** A list's items as a note's lines: open ones first, then checked ones marked done (unless left out). */
function itemsToText(list: KeepNode, includeChecked: boolean): string[] {
	const rows = getModel().items(list);
	return [
		...rows
			.filter(({ item }) => !item.checked)
			.map(({ depth, item }) => indented(item, depth)),
		...(includeChecked
			? rows
					.filter(({ item }) => item.checked)
					.map(({ depth, item }) => indented(item, depth, CHECK_MARK))
			: []),
	];
}

/** A note's lines as list items: bullets dropped, lines marked done checked. */
function linesToItems(tx: Tx, list: KeepNode, text: string): number {
	const lines = text.split("\n").filter((l) => l.trim());
	lines.forEach((line, x) => {
		tx.makeItem(list, {
			checked: isDone(line),
			sort: FIRST_ITEM_SORT - x * STEP,
			text: bareLine(line) || line.trim(),
		});
	});
	return lines.length;
}

export const keepConvert = defineTool({
	description:
		"Turn a Keep note into a checklist (one item per line, bullets dropped) or a checklist into a note. The original goes to " +
		"the trash (keep_undo reverses it). Not for shared notes, or notes with images, drawings, recordings or links.",
	destructive: true,
	name: "keep_convert",
	props: {
		include_checked: boolean(),
		title: NOTE_ARG,
		to: oneOf(["list", "note"]),
	},
	required: ["title", "to"],
	async run(args, ctx) {
		const original = resolve(args.title);
		const toList = args.to === "list";
		if (toList === (original.type === "LIST")) {
			throw new KeepError(`${quote(original.title)} is already a ${args.to}.`);
		}
		const others = sharedWith(original);
		if (others.length) {
			throw new KeepError(
				`${quote(original.title)} is shared with ${JSON.stringify(others)}: converting makes a new, unshared copy and trashes theirs, so it isn't done for shared notes.`,
			);
		}
		const children = [...getModel().nodes.values()].filter(
			(n) => n.parentId === original.id,
		);
		if (hasAttachments(original, children)) {
			throw new KeepError(
				`${quote(original.title)} has images, drawings, recordings or links, which converting would lose.`,
			);
		}
		const tx = new Tx();
		const made = tx.make(
			newTopNode({
				color: original.color,
				isArchived: original.isArchived,
				isPinned: original.isPinned,
				labelIds: structuredClone(original.labelIds),
				nodeSettings: structuredClone(original.nodeSettings),
				sortValue: sortOf(original) + 1,
				title: original.title,
				type: toList ? "LIST" : "NOTE",
			}),
		);
		let count: { items: number } | { lines: number };
		if (toList) {
			count = {
				items: linesToItems(tx, made, getModel().noteText(original)),
			};
		} else {
			const rows = itemsToText(original, args.include_checked !== false);
			tx.makeItem(made, { sort: NOTE_TEXT_SORT, text: rows.join("\n") });
			count = { lines: rows.length };
		}
		setTrashed(tx.edit(original), true);
		await commit(ctx, tx, {
			summary: `turned ${quote(original.title)} into a ${args.to}`,
		});
		return {
			converted: original.title,
			hint: "The original is in Keep's trash; keep_undo reverses this.",
			new_id: made.id,
			new_type: args.to,
			...count,
		};
	},
	write: true,
});

/** Labels, renamed or deleted: logged for history, though undo can't reverse them. */
async function changeLabel(
	ctx: CallContext,
	action: "delete" | "rename",
	args: { confirm?: string; name?: string; new_name?: string },
): Promise<Result> {
	const model = getModel();
	const found = model.labelNamed(args.name);
	if (!found) {
		const names = [...model.labelsByName().values()].map((l) => l.name).sort();
		throw new KeepError(
			`No label ${quote(args.name)}. Labels: ${JSON.stringify(names)}.`,
		);
	}
	const tx = new Tx();
	let newName: string | undefined;
	if (action === "rename") {
		newName = args.new_name?.trim();
		if (!newName) {
			throw new KeepError("Give new_name.");
		}
		const taken = model.labelNamed(newName);
		if (taken && taken.mainId !== found.mainId) {
			throw new KeepError(`A label ${quote(newName)} already exists.`);
		}
		renameLabel(tx, found, newName);
	} else {
		const onNotes = model
			.top()
			.filter((n) => liveLabelIds(n).includes(found.mainId))
			.map((n) => n.id);
		// a label on no note goes without asking
		const preview = gate(
			ctx,
			args,
			onNotes,
			{
				count: onNotes.length,
				hint: "The notes stay; only the label goes.",
				label: found.name,
				would: "delete",
			},
			{ over: 0 },
		);
		if (preview) {
			return preview;
		}
		deleteLabel(tx, found);
	}
	await commit(ctx, tx, {
		kind: "info",
		summary:
			newName === undefined
				? `deleted label ${quote(found.name)}`
				: `renamed label ${quote(found.name)} to ${quote(newName)}`,
	});
	return newName === undefined
		? { deleted_label: found.name }
		: { new_name: newName, renamed: found.name };
}

export const keepLabels = defineTool({
	description:
		"List the user's Keep labels and how many notes have each, or rename or delete one (deleting a label in use needs a " +
		"confirm_token). keep_update_note puts labels on notes.",
	name: "keep_labels",
	props: {
		action: oneOf(["list", "rename", "delete"]),
		confirm: CONFIRM_ARG,
		name: string(),
		new_name: string(),
	},
	async run(args, ctx) {
		if (args.action === "rename" || args.action === "delete") {
			return changeLabel(ctx, args.action, args);
		}
		const model = getModel();
		const counts = new Map<string, number>();
		for (const n of model.top()) {
			for (const name of model.noteLabels(n)) {
				counts.set(name, (counts.get(name) ?? 0) + 1);
			}
		}
		return {
			labels: [...model.labelsByName().values()]
				.sort((x, y) => byCodePoint(labelKey(x.name), labelKey(y.name)))
				.map((l) => ({ name: l.name, notes: counts.get(l.name ?? "") ?? 0 })),
		};
	},
	write: true,
});

export const keepShare = defineTool({
	description:
		"Share a Keep note with people, or stop sharing. Reaches other people: only when the user asked for exactly this in this " +
		"conversation. The first call returns what would happen and a confirm_token. Not available from a remote connector.",
	destructive: true,
	name: "keep_share",
	openWorld: true,
	props: {
		add: strings(),
		confirm: CONFIRM_ARG,
		remove: strings(),
		title: NOTE_ARG,
	},
	refuseFromBridge: true,
	required: ["title"],
	async run(args, ctx) {
		const note = resolve(args.title);
		const add = args.add ?? [];
		const remove = args.remove ?? [];
		if (!add.length && !remove.length) {
			return { shared_with: sharedWith(note), title: note.title };
		}
		const bad = [...add, ...remove].filter((x) => !EMAIL.test(x));
		if (bad.length) {
			throw new KeepError(`Not email addresses: ${JSON.stringify(bad)}.`);
		}
		const preview = gate(ctx, args, [note.id], {
			add,
			hint: "Sharing reaches other people: only if the user asked for exactly this in this conversation.",
			remove,
			title: note.title,
			would: "share",
		});
		if (preview) {
			return preview;
		}
		const tx = new Tx();
		requestSharing(tx, note, { add, remove });
		await commit(ctx, tx, {
			kind: "info",
			mayChangeSharing: true,
			summary: `shared ${quote(note.title)}: +${JSON.stringify(add)} -${JSON.stringify(remove)}`,
		});
		await getModel().sync({ force: true });
		return {
			added: add,
			removed: remove,
			shared_with: sharedWith(getModel().nodes.get(note.id) ?? note),
			title: note.title,
		};
	},
	write: true,
});

export const keepEmptyTrash = defineTool({
	description:
		"Delete the notes in Keep's trash forever. Can't be undone: only when the user asked in this conversation. The first call lists " +
		"them and returns a confirm_token. Not available from a remote connector.",
	destructive: true,
	name: "keep_empty_trash",
	props: { confirm: CONFIRM_ARG },
	refuseFromBridge: true,
	async run(args, ctx) {
		const gone = getModel().top({ trashed: true });
		if (!gone.length) {
			return { deleted_forever: 0 };
		}
		const preview = gate(
			ctx,
			args,
			gone.map((n) => n.id),
			{
				count: gone.length,
				hint: "Can't be undone (Keep empties its trash after 7 days anyway). Only if the user asked.",
				sample: gone.slice(0, SAMPLE_SIZE).map(summarize),
				would: "delete forever",
			},
		);
		if (preview) {
			return preview;
		}
		const tx = new Tx();
		for (const n of gone) {
			tx.delete(n);
		}
		await commit(ctx, tx, {
			kind: "info",
			summary: `deleted ${String(gone.length)} trashed notes forever`,
		});
		return { deleted_forever: gone.length };
	},
	write: true,
});
