import type { CallContext } from "../core/context.ts";
import type { ChangeEntry } from "./changeLog.ts";

import { KeepError } from "../core/errors.ts";
import { log, now, quote } from "../core/util.ts";
import { getChanges, getModel } from "../state.ts";
import {
	deleted,
	displayName,
	emailsWithAccess,
	type KeepNode,
	type Label,
	type NewItem,
	newItemNode,
	trashed,
} from "./nodes.ts";
import { field, recordFor, sameValue, type UndoField } from "./records.ts";

const CHECK_FIELDS = [
	"text",
	"checked",
	"title",
	"isArchived",
	"isPinned",
	"color",
	"superListItemId",
] as const satisfies readonly UndoField[];

export interface CommitOptions {
	/** "change" (undoable, the default), "info" (history only) or "undo" (with the change it undid). */
	kind?: "change" | "info" | "undo";
	/** keep_share's own change: who the note is shared with may change. */
	mayChangeSharing?: boolean;
	/** For an undo: ids it gave to nodes it made again. */
	remap?: Map<string, string>;
	summary: string;
	/** For an undo: the change it undid. */
	undid?: number;
}

/** A set of node changes sent together. edit() hands back a copy to change, so a failed send changes nothing. */
export class Tx {
	readonly before = new Map<string, KeepNode | undefined>();
	readonly changed = new Map<string, KeepNode>();
	/** The full label list to send, once a label is made, renamed or deleted (Keep takes them whole). */
	labels: Label[] | undefined;
	readonly order: string[] = [];

	/** Delete a node (Keep keeps a tombstone). */
	delete(node: KeepNode): KeepNode {
		const n = this.edit(node);
		(n.timestamps ??= {}).deleted = now();
		return n;
	}

	/** A copy of the node to change; `userEdited` marks it as edited by a person (sort moves aren't). */
	edit(node: KeepNode, options: { userEdited?: boolean } = {}): KeepNode {
		let n = this.changed.get(node.id);
		if (!n) {
			if (!this.before.has(node.id)) {
				const current = getModel().nodes.get(node.id);
				this.before.set(node.id, current && structuredClone(current));
			}
			n = structuredClone(node);
			this.changed.set(node.id, n);
			this.order.push(node.id);
		}
		const t = now();
		(n.timestamps ??= {}).updated = t;
		if (options.userEdited ?? true) {
			n.timestamps.userEdited = t;
		}
		return n;
	}

	/** A node this change makes. */
	make(node: KeepNode): KeepNode {
		this.before.set(node.id, undefined);
		this.changed.set(node.id, node);
		this.order.push(node.id);
		return node;
	}

	makeItem(parent: KeepNode, item: NewItem): KeepNode {
		return this.make(newItemNode(parent, item));
	}

	/**
	 * Mark the notes whose items this changes as edited, as Keep's own apps do, so "edited recently" finds them (a note
	 * this deletes stays as it is).
	 */
	touchParents(): void {
		const parents = new Set(
			this.order.flatMap((id) => this.changed.get(id)?.parentId ?? []),
		);
		for (const id of parents) {
			const parent = this.changed.get(id) ?? getModel().nodes.get(id);
			if (parent?.parentId === "root" && !deleted(parent)) {
				this.edit(parent);
			}
		}
	}

	/** The node as it will be once this change is sent. */
	view(node: KeepNode): KeepNode {
		return this.changed.get(node.id) ?? node;
	}
}

/** Send the changes, confirm Google kept them, and log what they replaced so keep_undo can put it back. */
export async function commit(
	ctx: CallContext,
	tx: Tx,
	options: CommitOptions,
): Promise<ChangeEntry | undefined> {
	if (!tx.changed.size && !tx.labels) {
		return undefined;
	}
	tx.touchParents();
	const nodes = tx.order.flatMap((id) => tx.changed.get(id) ?? []);
	const logChange = (partial: boolean) =>
		getChanges().append(ctx, {
			before: tx.order.flatMap((id) => {
				const after = tx.changed.get(id);
				const record = after && recordFor(tx.before.get(id), after);
				return record ? [record] : [];
			}),
			kind: options.kind ?? "change",
			summary: options.summary,
			...(options.remap?.size
				? { remap: Object.fromEntries(options.remap) }
				: {}),
			...(partial ? { partial: true } : {}),
			...(!partial && options.undid !== undefined
				? { undid: options.undid }
				: {}),
		});
	try {
		const echoed = await getModel().sync({
			labels: tx.labels,
			send: nodes,
		});
		await confirmLanded(nodes, echoed, ctx.tool);
		if (!options.mayChangeSharing) {
			assertSharingUnchanged(tx, ctx.tool);
		}
	} catch (error) {
		logChange(true); // some of it may have arrived: keep it undoable
		throw error;
	}
	return logChange(false);
}

/** Nothing but keep_share may change who a note is shared with: if a change did, say so loudly. */
function assertSharingUnchanged(tx: Tx, tool: string): void {
	for (const [id, before] of tx.before) {
		const after = getModel().nodes.get(id);
		if (before?.parentId !== "root" || !after) {
			continue;
		}
		const was = [...emailsWithAccess(before)].sort();
		const is = [...emailsWithAccess(after)].sort();
		if (!sameValue(was, is)) {
			log(`${tool}: sharing changed on ${quote(before.title)}`);
			throw new KeepError(
				`Tell the user: who ${quote(before.title)} is shared with changed during this edit (was ${JSON.stringify(was)}, now ${JSON.stringify(is)}). keep_share can put it back.`,
			);
		}
	}
}

/**
 * Check Google kept every node as sent. Nodes it didn't echo are checked with a full sync and sent again once (the
 * same ids and contents, so nothing can be made twice); nodes it echoed with other values mean it refused them.
 */
async function confirmLanded(
	nodes: KeepNode[],
	echoed: Set<string>,
	tool: string,
): Promise<void> {
	const missing = nodes.filter((n) => !echoed.has(n.id));
	if (missing.length) {
		log(
			`${tool}: ${String(missing.length)}/${String(nodes.length)} not echoed`,
		);
		await getModel().sync({ force: true });
		const lost = missing.filter((n) => !landed(n));
		if (lost.length) {
			await getModel().sync({ send: lost });
			await getModel().sync({ force: true });
			if (!lost.every(landed)) {
				throw new KeepError(
					"Google didn't confirm the change. Read the note before retrying.",
				);
			}
		}
	}
	const refused = nodes.filter((n) => echoed.has(n.id) && !landed(n));
	if (refused.length) {
		log(
			`${tool}: Google kept other values for ${String(refused.length)} node(s)`,
		);
		const names = refused.slice(0, 5).map((n) => quote(displayName(n)));
		throw new KeepError(
			`Google Keep didn't accept part of this change (${names.join(", ")}). Read the note to see where it stands.`,
		);
	}
}

/** Whether a node is in Keep the way we sent it (gone, if we deleted it). */
function landed(n: KeepNode): boolean {
	const have = getModel().nodes.get(n.id);
	if (deleted(n)) {
		return !have;
	}
	return (
		have !== undefined &&
		trashed(have) === trashed(n) &&
		CHECK_FIELDS.every(
			(f) => !(f in n) || sameValue(field(have, f), field(n, f)),
		)
	);
}
