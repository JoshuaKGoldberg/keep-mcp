/** The tools about the tools: keep_history, keep_undo, keep_preset and keep_status. */
import type { CallContext } from "../core/context.ts";
import type { Preset } from "../keep/presetStore.ts";

import { byThisConversation, callerKind } from "../core/context.ts";
import { errorText, KeepError, SignedOut } from "../core/errors.ts";
import {
	clamp,
	lastSpan,
	localTime,
	MINUTE_MS,
	quote,
	TIME_ZONE,
} from "../core/util.ts";
import {
	changesToUndo,
	UNDO_WINDOW_MS,
	undoable,
	undoChanges,
	undoneSeqs,
} from "../keep/undo.ts";
import { getBrowser, getChanges, getModel, getPresets } from "../state.ts";
import {
	boolean,
	defineTool,
	integer,
	NOTE_ARG,
	oneOf,
	string,
	strings,
} from "./define.ts";
import { CONFIRM_ARG, gate } from "./gate.ts";
import { resolve } from "./resolve.ts";

const HISTORY_DEFAULT = 10;
const HISTORY_MAX = 100;
const UNDO_STEPS_MAX = 20;
const PRESET_FIELDS = [
	"title",
	"include_checked",
	"group_by",
	"categories",
	"detail",
] as const satisfies readonly (keyof Preset)[];
const STARTED = Date.now();

/** The changes made through these tools (undos included), newest first. */
function history(ctx: CallContext, limit: number): Record<string, unknown> {
	const entries = getChanges().entries();
	const undone = undoneSeqs(entries);
	const older = Math.max(0, entries.length - limit);
	return {
		changes: entries
			.slice(-limit)
			.reverse()
			.map((e) => ({
				seq: e.seq,
				summary: e.summary,
				tool: e.tool,
				when: localTime(e.t),
				...(undoable(e) ? {} : { undoable: false }),
				...(e.kind === "undo" && e.undid !== undefined
					? { undid: e.undid }
					: {}),
				...(undone.has(e.seq) ? { undone: true } : {}),
				...(e.partial ? { partial: true } : {}),
				...(callerKind(e.caller) ? { via: callerKind(e.caller) } : {}),
				...(byThisConversation(e.caller, ctx)
					? { by_this_conversation: true }
					: {}),
			})),
		...(older ? { older } : {}),
		times_in: TIME_ZONE,
	};
}

export const keepHistory = defineTool({
	description:
		"Changes made to Keep through these tools (by any Claude conversation), undos included, newest first.",
	name: "keep_history",
	props: { limit: integer() },
	run: (args, ctx) =>
		history(ctx, clamp(args.limit, 1, HISTORY_MAX, HISTORY_DEFAULT)),
	sync: "none",
});

export const keepUndo = defineTool({
	description:
		`Undo this conversation's latest change(s) to Keep from ${lastSpan(UNDO_WINDOW_MS)} (steps, default 1): restores what it changed, brings ` +
		"back deleted items, trashes notes it made. Anything changed again since is left alone and reported. seq undoes one " +
		"change from keep_history (an undo's own seq puts back what it undid; the Claude app's chats count as one conversation); undoing another conversation's changes (seq or " +
		"any_caller) needs a confirm_token. Sharing, emptying the trash and label changes can't be undone.",
	name: "keep_undo",
	props: {
		any_caller: boolean(),
		confirm: CONFIRM_ARG,
		seq: integer(),
		steps: integer(),
	},
	async run(args, ctx) {
		const todo = changesToUndo(ctx, {
			anyCaller: args.any_caller,
			seq: args.seq,
			steps: clamp(args.steps, 1, UNDO_STEPS_MAX, 1),
		});
		const others = todo.filter((e) => e.caller !== ctx.caller);
		if (others.length) {
			const preview = gate(
				ctx,
				args,
				todo.map((e) => String(e.seq)),
				{
					changes: todo.map((e) => ({ seq: e.seq, was: e.summary })),
					hint: "Made by another conversation: check with the user first.",
					would: "undo",
				},
			);
			if (preview) {
				return preview;
			}
		}
		return undoChanges(ctx, todo);
	},
	write: true,
});

export const keepPreset = defineTool({
	description:
		"Saved names for keep_read, like 'groceries' = the shopping list's food items. A preset's name also works as a note name in every tool.",
	name: "keep_preset",
	props: {
		action: oneOf(["list", "set", "delete"]),
		categories: strings(),
		detail: boolean(),
		group_by: oneOf(["aisle"]),
		include_checked: boolean(),
		name: string(),
		title: NOTE_ARG,
	},
	async run(args) {
		const presets = getPresets();
		if (!args.action || args.action === "list") {
			return { presets: Object.fromEntries(presets.all()) };
		}
		const name = args.name?.trim();
		if (!name) {
			throw new KeepError("Give a name.");
		}
		if (args.action === "delete") {
			if (!presets.delete(name)) {
				throw new KeepError(`No preset ${quote(name)}.`);
			}
		} else {
			if (!args.title) {
				throw new KeepError("A preset needs the title of the note it reads.");
			}
			await getModel().sync();
			resolve(args.title); // it must name a note
			presets.set(
				name,
				Object.fromEntries(
					PRESET_FIELDS.filter((k) => args[k] !== undefined).map((k) => [
						k,
						args[k],
					]),
				),
			);
		}
		return { presets: Object.fromEntries(presets.all()) };
	},
	sync: "none", // only setting one reads the notes
	write: true,
});

export const keepStatus = defineTool({
	description:
		"Health check: whether the Keep sign-in works, sync time, and counts.",
	name: "keep_status",
	props: {},
	async run() {
		let health: Record<string, unknown>;
		try {
			const started = Date.now();
			await getModel().sync({ force: true });
			health = { signed_in: true, sync_ms: Date.now() - started };
		} catch (error) {
			health = {
				problem: errorText(error),
				signed_in: error instanceof SignedOut ? false : null,
			};
		}
		const model = getModel();
		const tops = model.top();
		const upMinutes = (Date.now() - STARTED) / MINUTE_MS;
		return {
			daemon: {
				pid: process.pid,
				runtime: `node ${process.version}`,
				tab_open: getBrowser().open,
				up_minutes: Math.round(upMinutes * 10) / 10,
			},
			...health,
			archived: tops.filter((n) => n.isArchived).length,
			in_trash: model.top({ trashed: true }).length,
			labels: model.labels.size,
			list_items: [...model.nodes.values()].filter(
				(n) => n.type === "LIST_ITEM",
			).length,
			lists: tops.filter((n) => n.type === "LIST").length,
			notes: tops.filter((n) => n.type === "NOTE").length,
			presets: [...getPresets().all().keys()].sort(),
			undo_log_entries: getChanges()
				.entries()
				.filter((e) => e.kind === "change").length,
		};
	},
	sync: "none", // it syncs in full itself, to time it
});
