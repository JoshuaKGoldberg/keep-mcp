import type { ActivityEvent } from "./activity.ts";
import type { KeepApi } from "./browser.ts";

import { KeepError } from "../core/errors.ts";
import {
	loadJson,
	log,
	now,
	privateWrite,
	randomTenDigits,
} from "../core/util.ts";
import {
	bySortDesc,
	deleted,
	isChecked,
	type KeepNode,
	type Label,
	labelKey,
	liveLabelIds,
	trashed,
	wire,
} from "./nodes.ts";

/** A sync this recent is fresh enough to read from (the daemon also syncs every few seconds after a call). */
const FRESH_MS = 3000;
/** A write syncs first unless the last sync was this recent, so it doesn't send fields stale enough to undo an edit. */
const WRITE_FRESH_MS = 1000;
const SLOW_SYNC_MS = 800;
/** The cache file's format: a cache in any other is ignored. */
const CACHE_VERSION = 1;
const MAX_PAGES = 200;

export interface ListRow {
	depth: number;
	item: KeepNode;
}

export interface ModelOptions {
	/** Where to keep the notes between daemon runs (none: start empty, as tests do). */
	cachePath?: string;
	/** Told about list items checked, added or deleted elsewhere or by us, as syncs notice them. */
	onActivity?: (events: ActivityEvent[]) => void;
}

export interface SyncOptions {
	/** Sync even if the last sync was recent. */
	force?: boolean;
	/** The full label list to send (labels made, renamed or deleted). */
	labels?: Label[];
	/** Nodes to send up first. */
	send?: KeepNode[];
}

interface CacheFile {
	labels?: Record<string, Label>;
	nodes: Record<string, KeepNode>;
	since?: string;
	synced_at?: string;
	v: number;
	version?: string;
}

interface ChangesResponse {
	forceFullResync?: boolean;
	nodes?: KeepNode[];
	toVersion?: string;
	truncated?: boolean;
	userInfo?: { labels?: Label[] };
}

const isItemOrTombstone = (n: KeepNode) =>
	n.type === "LIST_ITEM" || !("type" in n);

/** Every note, synced incrementally from Keep, kept on disk between daemon runs. */
export class Model {
	labels = new Map<string, Label>();
	nodes = new Map<string, KeepNode>();
	/** When activity tracking began. */
	since = now();
	readonly #api: KeepApi;
	#dirty = false;
	/** True while applying a first (full) sync, whose nodes aren't activity. */
	#initial = true;
	#lastSyncAt: string | undefined;
	#lastSyncMs = 0;
	readonly #options: ModelOptions;
	/** Identifies this client to Keep, like the Android app's session ids. */
	readonly #session = `s--${String(Date.now())}--${String(randomTenDigits())}`;
	#version: string | undefined;

	constructor(api: KeepApi, options: ModelOptions = {}) {
		this.#api = api;
		this.#options = options;
		this.#load();
	}

	/** Items directly under a list (sub-items included), in no particular order. */
	childrenOf(parentId: string): KeepNode[] {
		return [...this.nodes.values()].filter(
			(n) => n.parentId === parentId && n.type === "LIST_ITEM",
		);
	}

	/** Just the items of a list, in Keep's order. */
	itemNodes(list: KeepNode): KeepNode[] {
		return this.items(list).map((row) => row.item);
	}

	/** A list's items in Keep's order (higher sortValue first), each followed by its sub-items. */
	items(list: KeepNode): ListRow[] {
		const kids = this.childrenOf(list.id);
		const ids = new Set(kids.map((k) => k.id));
		const subs = new Map<string, KeepNode[]>();
		const roots: KeepNode[] = [];
		for (const k of kids) {
			const parent = k.superListItemId ?? "";
			if (ids.has(parent)) {
				subs.set(parent, [...(subs.get(parent) ?? []), k]);
			} else {
				roots.push(k);
			}
		}
		return roots
			.sort(bySortDesc)
			.flatMap((root) => [
				{ depth: 0, item: root },
				...(subs.get(root.id) ?? [])
					.sort(bySortDesc)
					.map((item) => ({ depth: 1, item })),
			]);
	}

	/** The live label by this name (labelKey's rule), if any. */
	labelNamed(name: string | undefined): Label | undefined {
		return this.labelsByName().get(labelKey(name));
	}

	/** Labels by lowercase name. */
	labelsByName(): Map<string, Label> {
		return new Map(
			[...this.labels.values()]
				.filter((l) => !deleted(l))
				.map((l) => [labelKey(l.name), l]),
		);
	}

	/** Names of a note's labels (ids of labels that no longer exist are left out). */
	noteLabels(n: KeepNode): string[] {
		return liveLabelIds(n).flatMap((id) => this.labels.get(id)?.name ?? []);
	}

	/** A note's text as lines (none for an empty note). */
	noteRows(note: KeepNode): string[] {
		const text = this.noteText(note);
		return text ? text.split("\n") : [];
	}

	noteText(note: KeepNode): string {
		return this.textNode(note)?.text ?? note.text ?? "";
	}

	/** A list's top-level items in Keep's order. */
	rootItems(list: KeepNode): KeepNode[] {
		return this.items(list)
			.filter((row) => row.depth === 0)
			.map((row) => row.item);
	}

	save(): void {
		if (!this.#dirty || !this.#version || !this.#options.cachePath) {
			return;
		}
		try {
			const file: CacheFile = {
				labels: Object.fromEntries(this.labels),
				nodes: Object.fromEntries(this.nodes),
				since: this.since,
				synced_at: now(),
				v: CACHE_VERSION,
				version: this.#version,
			};
			privateWrite(this.#options.cachePath, JSON.stringify(file));
			this.#dirty = false;
		} catch (e) {
			log(`couldn't save the cache: ${String(e)}`);
		}
	}

	/** The sub-items of an item. */
	subItems(list: KeepNode, item: KeepNode): KeepNode[] {
		return this.childrenOf(list.id).filter(
			(k) => k.superListItemId === item.id,
		);
	}

	/**
	 * Fetch what changed since the last sync, sending `send` nodes up first. Returns the ids Google echoed back.
	 * Without anything to send, a recent sync counts as fresh.
	 */
	async sync(options: SyncOptions = {}): Promise<Set<string>> {
		const send = options.send ?? [];
		if (
			!send.length &&
			!options.labels &&
			!options.force &&
			this.#isFresh(FRESH_MS)
		) {
			return new Set();
		}
		const started = Date.now();
		const echoed = new Set<string>();
		const events: ActivityEvent[] = [];
		const mine = new Set(send.map((n) => n.id));
		this.#initial = this.#version === undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const response = (await this.#api.post(
				"changes",
				this.#request(
					page === 0 ? send : [],
					page === 0 ? options.labels : undefined,
				),
			)) as ChangesResponse;
			if (response.forceFullResync) {
				this.#reset();
				if (send.length) {
					throw new KeepError(
						"Don't retry yet: Google asked for a full resync in the middle of a change. Read the note to see whether the change happened.",
					);
				}
				continue;
			}
			this.#applyPage(response, mine, echoed, events);
			if (!response.truncated) {
				break;
			}
		}
		this.#lastSyncMs = Date.now();
		this.#lastSyncAt = now();
		const took = Date.now() - started;
		if (took > SLOW_SYNC_MS) {
			log(
				`slow sync ${String(took)}ms: sent ${String(send.length)} node(s), ${this.#initial ? "first" : "incremental"}`,
			);
		}
		if (options.labels) {
			this.#applySentLabels(options.labels);
		}
		if (events.length) {
			this.#options.onActivity?.(events);
		}
		this.save();
		return echoed;
	}

	/** Sync unless the last sync was very recent: before a change, so it builds on what's there now. */
	async syncForWrite(): Promise<void> {
		if (!this.#isFresh(WRITE_FRESH_MS)) {
			await this.sync({ force: true });
		}
	}

	textNode(note: KeepNode): KeepNode | undefined {
		return this.childrenOf(note.id)[0];
	}

	/** Notes and lists, pinned first, then Keep's order; current ones unless asked for archived or trashed ones. */
	top(options: { archived?: boolean; trashed?: boolean } = {}): KeepNode[] {
		return [...this.nodes.values()]
			.filter(
				(n) =>
					n.parentId === "root" &&
					(n.type === "NOTE" || n.type === "LIST") &&
					trashed(n) === Boolean(options.trashed) &&
					(options.archived === undefined ||
						Boolean(n.isArchived) === options.archived),
			)
			.sort(
				(a, b) =>
					Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) ||
					bySortDesc(a, b),
			);
	}

	#applyPage(
		response: ChangesResponse,
		mine: Set<string>,
		echoed: Set<string>,
		events: ActivityEvent[],
	): void {
		if (response.userInfo?.labels) {
			this.labels = new Map(response.userInfo.labels.map((l) => [l.mainId, l]));
			this.#dirty = true;
		}
		// lists before their items, so activity knows each item's list
		const incoming = [...(response.nodes ?? [])].sort(
			(a, b) => Number(isItemOrTombstone(a)) - Number(isItemOrTombstone(b)),
		);
		for (const n of incoming) {
			if ("mergeConflict" in n) {
				throw new KeepError(
					"Google reported a conflicting edit to the same note; read it again and retry.",
				);
			}
			echoed.add(n.id);
			this.#observe(n, this.nodes.get(n.id), mine.has(n.id), events);
			this.#dirty = true;
			if (deleted(n)) {
				this.nodes.delete(n.id);
			} else {
				delete n.shareRequests; // a one-time request: sending it again would share again
				this.nodes.set(n.id, n);
			}
		}
		this.#version = response.toVersion ?? this.#version;
	}

	/** What we sent is what Google now has, whether or not it sent the labels back. */
	#applySentLabels(labels: Label[]): void {
		for (const label of labels) {
			if (deleted(label)) {
				this.labels.delete(label.mainId);
			} else {
				this.labels.set(label.mainId, label);
			}
		}
		this.#dirty = true;
	}

	#isFresh(withinMs: number): boolean {
		return (
			this.#version !== undefined && Date.now() - this.#lastSyncMs < withinMs
		);
	}

	#load(): void {
		if (!this.#options.cachePath) {
			return;
		}
		const cache = loadJson<CacheFile | undefined>(
			this.#options.cachePath,
			undefined,
		);
		if (cache?.v === CACHE_VERSION && cache.version) {
			this.nodes = new Map(
				Object.entries(cache.nodes).filter(([, n]) => !deleted(n)),
			);
			this.labels = new Map(Object.entries(cache.labels ?? {}));
			this.#version = cache.version;
			this.since = cache.since ?? this.since;
			this.#lastSyncAt = cache.synced_at;
		}
	}

	/** Keep doesn't keep times for list items, so note checks, adds and deletes as syncs bring them in. */
	#observe(
		n: KeepNode,
		old: KeepNode | undefined,
		mine: boolean,
		events: ActivityEvent[],
	): void {
		if ((n.type ?? old?.type) !== "LIST_ITEM" || this.#initial) {
			return;
		}
		const parent = this.nodes.get(n.parentId ?? old?.parentId ?? "");
		if (parent?.type !== "LIST") {
			return;
		}
		let event: ActivityEvent["event"] | undefined;
		if (deleted(n)) {
			event = old ? "deleted" : undefined;
		} else if (!old) {
			// One of ours that comes in checked was moved, converted or brought back by an undo, not checked off now
			// (so its last check time stays the real one)
			event = !n.checked ? "added" : mine ? undefined : "checked";
		} else if (isChecked(old) !== isChecked(n)) {
			event = n.checked ? "checked" : "unchecked";
		} else if ((old.text ?? "") !== (n.text ?? "")) {
			event = "edited";
		}
		if (event) {
			events.push({
				after: mine ? null : this.#lastSyncAt,
				by: mine ? "claude" : "elsewhere",
				event,
				id: n.id,
				item: (deleted(n) ? old?.text : n.text) ?? "",
				list: parent.title ?? "",
				list_id: parent.id,
				t: now(),
			});
		}
	}

	/** The body of a sync request: what to send, and where we're up to. */
	#request(
		send: KeepNode[],
		labels: Label[] | undefined,
	): Record<string, unknown> {
		return {
			clientTimestamp: now(),
			nodes: send.map(wire),
			requestHeader: {
				// what Keep's Android client says it supports (gkeepapi sends the same): colors, pins, labels, annotations,
				// sharing, drawings, trash, indented items, shared-note edits, compact blobs, and change statuses
				capabilities: [
					"NC",
					"PI",
					"LB",
					"AN",
					"SH",
					"DR",
					"TR",
					"IN",
					"SNB",
					"MI",
					"CO",
				].map((type) => ({ type })),
				clientPlatform: "ANDROID",
				clientSessionId: this.#session,
				clientVersion: { build: "9", major: "9", minor: "9", revision: "9" },
			},
			...(labels ? { userInfo: { labels } } : {}),
			...(this.#version ? { targetVersion: this.#version } : {}),
		};
	}

	/** Google asked for a full resync: start over, and start activity tracking over too (its gap is unknown). */
	#reset(): void {
		this.nodes = new Map();
		this.labels = new Map();
		this.#version = undefined;
		this.#initial = true;
		this.since = now();
	}
}
