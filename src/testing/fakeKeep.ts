/** An in-memory Keep for tests: speaks the sync protocol's "changes" endpoint, with switches to misbehave. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { KeepApi, KeepTab } from "../keep/browser.ts";

import { ActivityLog } from "../keep/activity.ts";
import { ChangeLog } from "../keep/changeLog.ts";
import { Model } from "../keep/model.ts";
import { deleted, type KeepNode } from "../keep/nodes.ts";
import { STEP } from "../keep/positions.ts";
import { PresetStore } from "../keep/presetStore.ts";
import { runTool } from "../server/run.ts";
import { getModel, useState } from "../state.ts";
import { indented } from "../tools/views.ts";

/** No browser in tests: Keep is the fake. */
const NO_TAB: KeepTab = {
	close: () => Promise.resolve(),
	ensure: () => Promise.reject(new Error("tests have no browser")),
	lastUse: 0,
	open: false,
};
/** The conversation tests call tools as. */
const TEST_CALLER = "cc:1";
/** How rows mark a checked item. */
const CHECKED = "[x] ";
/** The sortValue of a fixture list's first item. */
const FIRST_SORT = 1_000_000;

interface SentBody {
	nodes?: KeepNode[];
}

export class FakeKeep implements KeepApi {
	/** Echo notes as if Google had dropped who they're shared with. */
	dropSharing = false;
	/** Make the next sync fail before anything arrives (the network went down). */
	failNext = false;
	readonly notes = new Map<string, KeepNode>();
	/** Nodes Google "refuses": echoed back with their stored values instead of what was sent. */
	readonly refuse = new Set<string>();
	#version = 1;

	post(
		_path: string,
		body: unknown,
	): Promise<{ nodes: KeepNode[]; toVersion: string }> {
		if (this.failNext) {
			this.failNext = false;
			return Promise.reject(new Error("network down"));
		}
		const echoed: KeepNode[] = [];
		for (const sent of (body as SentBody).nodes ?? []) {
			if (this.refuse.has(sent.id)) {
				const kept = this.notes.get(sent.id);
				if (kept) {
					echoed.push(structuredClone(kept));
				}
			} else if (deleted(sent)) {
				this.notes.delete(sent.id);
				echoed.push({ id: sent.id, timestamps: sent.timestamps });
			} else {
				const stored: KeepNode = {
					...structuredClone(sent),
					serverId: this.notes.get(sent.id)?.serverId ?? `server-${sent.id}`,
				};
				delete stored.shareRequests;
				this.notes.set(sent.id, stored);
				echoed.push(structuredClone(stored));
			}
		}
		if (this.dropSharing) {
			for (const n of echoed) {
				n.roleInfo = [];
			}
		}
		return Promise.resolve({
			nodes: echoed,
			toVersion: String(++this.#version),
		});
	}
}

/** Put a list into the fake Keep and model: rows top first, "  " indents a sub-item, "[x] " checks one. */
export function addList(
	keep: FakeKeep,
	title: string,
	rows: string[],
): KeepNode {
	const list: KeepNode = {
		id: `list-${title}`,
		parentId: "root",
		title,
		type: "LIST",
	};
	const nodes: KeepNode[] = [list];
	let parent: KeepNode | undefined;
	rows.forEach((row, n) => {
		const sub = row.startsWith("  ");
		const plain = row.trim();
		const checked = plain.startsWith(CHECKED);
		const item: KeepNode = {
			checked,
			id: `${list.id}-${String(n)}`,
			parentId: list.id,
			sortValue: FIRST_SORT - n * STEP,
			superListItemId: sub ? (parent?.id ?? null) : null,
			text: checked ? plain.slice(CHECKED.length) : plain,
			type: "LIST_ITEM",
		};
		parent = sub ? parent : item;
		nodes.push(item);
	});
	store(keep, nodes);
	return list;
}

export function addNote(
	keep: FakeKeep,
	title: string,
	text: string,
	extra: Partial<KeepNode> = {},
): KeepNode {
	const note: KeepNode = {
		id: `note-${title}`,
		parentId: "root",
		title,
		type: "NOTE",
		...extra,
	};
	const body: KeepNode = {
		id: `${note.id}-text`,
		parentId: note.id,
		text,
		type: "LIST_ITEM",
	};
	store(keep, [note, body]);
	return note;
}

/** Run a tool as a conversation would. */
export function call(
	tool: string,
	args: Record<string, unknown>,
	caller = TEST_CALLER,
): Promise<Record<string, unknown>> {
	return runTool(tool, args, caller) as Promise<Record<string, unknown>>;
}

/** Run a tool that returns rows (keep_list, keep_search). */
export async function callRows(
	tool: string,
	args: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
	const rows = await runTool(tool, args, TEST_CALLER);
	if (!Array.isArray(rows)) {
		throw new Error(`${tool} didn't return rows`);
	}
	return rows;
}

/** The value, which a test's setup guarantees is there. */
export function must<T>(value: null | T | undefined, what = "fixture"): T {
	if (value === null || value === undefined) {
		throw new Error(`missing ${what}`);
	}
	return value;
}

/** A list as text rows, checked ones marked: for comparing in tests. */
export function rowsOf(list: KeepNode): string[] {
	return getModel()
		.items(list)
		.map(({ depth, item }) =>
			indented(item, depth, item.checked ? CHECKED : ""),
		);
}

/** A fresh fake Keep, model and logs for one test (state files in a new temp folder). */
export function useFakeKeep(): FakeKeep {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-test-"));
	const keep = new FakeKeep();
	const activity = new ActivityLog(
		path.join(dir, "activity.jsonl"),
		() => getModel().since,
	);
	useState({
		activity,
		browser: NO_TAB,
		changes: new ChangeLog(path.join(dir, "changes.jsonl")),
		model: new Model(keep, {
			onActivity: (events) => {
				activity.record(events);
			},
		}),
		presets: new PresetStore(path.join(dir, "presets.json")),
	});
	return keep;
}

/** Put nodes in both the fake Keep and the model, as if a sync had brought them. */
function store(keep: FakeKeep, nodes: KeepNode[]): void {
	for (const n of nodes) {
		keep.notes.set(n.id, structuredClone(n));
		getModel().nodes.set(n.id, n);
	}
}
