import type { ActivityEvent } from "../keep/activity.ts";

/** The reading tools: keep_list, keep_read, keep_search, keep_find_item, keep_activity and keep_usuals. */
import { KeepError } from "../core/errors.ts";
import {
	DAY_MS,
	descending,
	localTime,
	parseTime,
	positiveOr,
	quote,
	TIME_ZONE,
} from "../core/util.ts";
import {
	colorOf,
	isChecked,
	type KeepNode,
	labelKey,
	trashed,
} from "../keep/nodes.ts";
import { type Preset, presetKey } from "../keep/presetStore.ts";
import {
	type Aisle,
	aisle,
	AISLE_ORDER,
	FOOD_AISLES,
} from "../match/aisles.ts";
import {
	key,
	nonEmpty,
	type NonEmpty,
	repeatKey,
	sameItem,
	score,
} from "../match/words.ts";
import { getActivity, getModel, getPresets } from "../state.ts";
import { colorValue, parseDateArg } from "./args.ts";
import {
	boolean,
	defineTool,
	integer,
	NOTE_ARG,
	number,
	oneOf,
	string,
	strings,
} from "./define.ts";
import { presetNamed } from "./presets.ts";
import { latest, needList, peek, resolve, summarize } from "./resolve.ts";
import { indented, itemView, withMeta } from "./views.ts";

const EVENT_HEADINGS = [
	["checked", "checked_off"],
	["added", "added"],
	["unchecked", "unchecked"],
	["deleted", "deleted"],
	["edited", "edited"],
] as const;

// keep_list with_items: how much of each note, and how many of each list's items
const LIST_NOTE_CHARS = 200;
const LIST_ITEMS_SHOWN = 30;

// keep_read: how many checked items include_checked shows (the latest), and where a long note is cut unless full
const READ_CHECKED = 100;
const READ_NOTE_CHARS = 4000;

// keep_search: how many notes by default, how many matching items a row shows and how close one must be, and a
// snippet's text before and after the first word found
const SEARCH_LIMIT = 25;
const ITEMS_SHOWN = 10;
const ITEM_SCORE = 0.85;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 80;

// keep_find_item: how many matches, and how close a fuzzy one must be to be worth mentioning
const FIND_SHOWN = 20;
const FIND_SCORE = 0.7;

// keep_activity: the days it looks back by default, how many events and edited notes it lists, and how much of an
// untitled note names it
const ACTIVITY_DAYS = 7;
const ACTIVITY_SHOWN = 60;
const EDITED_NOTES_SHOWN = 30;
const UNTITLED_CHARS = 40;

// keep_usuals: how many by default, how often an item must have been checked off, and how many already on the list
// it names
const USUALS_SHOWN = 15;
const USUAL_TIMES = 2;
const ALREADY_ON_SHOWN = 10;

/** Whether a note has a label (case aside). */
function hasLabel(n: KeepNode, label: string): boolean {
	return getModel()
		.noteLabels(n)
		.some((l) => labelKey(l) === labelKey(label));
}

export const keepList = defineTool({
	description:
		"List the user's Google Keep notes and lists (pinned first, then Keep's order), with unchecked counts, labels and colors. " +
		"with_items: true also gives each list's unchecked items and each note's start, for \"what's on my lists\".",
	name: "keep_list",
	props: {
		include_archived: boolean(),
		label: string("Only notes with this label."),
		with_items: boolean(),
	},
	run(args) {
		const model = getModel();
		const { label } = args;
		return model
			.top(args.include_archived ? {} : { archived: false })
			.filter((n) => !label || hasLabel(n, label))
			.map((n) => {
				const row = withMeta(n, summarize(n), { sharing: false });
				if (n.type !== "LIST") {
					return args.with_items
						? { ...row, text: model.noteText(n).slice(0, LIST_NOTE_CHARS) }
						: row;
				}
				const open = model.items(n).filter(({ item }) => !item.checked);
				return {
					...row,
					unchecked: open.length,
					...(args.with_items
						? {
								items: open
									.slice(0, LIST_ITEMS_SHOWN)
									.map(({ depth, item }) => indented(item, depth)),
							}
						: {}),
				};
			});
	},
});

interface ListView {
	categories?: string[];
	detail?: boolean;
	groupBy?: "aisle";
	includeChecked?: boolean;
}

function readList(list: KeepNode, view: ListView): Record<string, unknown> {
	const wanted = view.categories?.map((c) => c.toLowerCase());
	const aisles =
		wanted &&
		(wanted.length === 1 && wanted[0] === "food"
			? FOOD_AISLES
			: new Set(wanted));
	const rows = getModel()
		.items(list)
		.filter(({ item }) => !aisles || aisles.has(aisle(item.text)));
	const open = rows.filter(({ item }) => !item.checked);
	const checked = rows.filter(({ item }) => item.checked);
	const out: Record<string, unknown> = {
		id: list.id,
		title: list.title ?? "",
		type: "list",
	};
	if (view.groupBy === "aisle") {
		const groups = new Map<Aisle, unknown[]>();
		for (const { item } of open) {
			groups.set(aisle(item.text), [
				...(groups.get(aisle(item.text)) ?? []),
				itemView(item, 0, view),
			]);
		}
		out.by_aisle = Object.fromEntries(
			AISLE_ORDER.filter((g) => groups.has(g)).map((g) => [g, groups.get(g)]),
		);
	} else {
		out.items = open.map(({ depth, item }) => itemView(item, depth, view));
	}
	out.checked_count = checked.length;
	if (view.includeChecked) {
		const when = getActivity().checkedAt(checked.map(({ item }) => item));
		const recent = [...checked]
			.sort(descending(({ item }) => when.get(item.id) ?? ""))
			.slice(0, READ_CHECKED);
		out.checked = recent.map(({ depth, item }) => itemView(item, depth, view));
		if (checked.length > READ_CHECKED) {
			out.hint = `The ${String(READ_CHECKED)} most recently checked of ${String(checked.length)}.`;
		}
	}
	return out;
}

/** What keep_read should read: a preset (by name, or a title that names one but no note) or the note named. */
function readTarget(
	title: string | undefined,
	presetName: string | undefined,
): { preset?: Preset; presetName?: string; ref: string } {
	if (presetName) {
		const preset = getPresets().get(presetName);
		if (!preset?.title) {
			const names = [...getPresets().all().keys()].sort();
			throw new KeepError(
				`No preset ${quote(presetName)}. Presets: ${JSON.stringify(names)}.`,
			);
		}
		return { preset, presetName: presetKey(presetName), ref: preset.title };
	}
	if (!title) {
		throw new KeepError("Give title (or a preset).");
	}
	const named = presetNamed(title);
	return named
		? { preset: named.preset, presetName: named.name, ref: named.title }
		: { ref: title };
}

export const keepRead = defineTool({
	description:
		"Read a Keep note or list: give title (or a preset). Lists show unchecked items, sub-items indented, plus checked_count; " +
		`include_checked adds the ${String(READ_CHECKED)} most recently checked (Shopping has hundreds). group_by 'aisle' groups a ` +
		`shopping list by store section. Long notes are cut at ${String(READ_NOTE_CHARS)} characters unless full: true.`,
	name: "keep_read",
	props: {
		categories: strings(
			`Only items in these aisles (${AISLE_ORDER.join(", ")}), or ['food'].`,
		),
		detail: boolean("Items as objects with ids."),
		full: boolean(),
		group_by: oneOf(["aisle"]),
		include_checked: boolean(),
		preset: string(
			"A saved preset, like 'groceries' (keep_preset lists them).",
		),
		title: NOTE_ARG,
	},
	run(args) {
		const { preset, presetName, ref } = readTarget(args.title, args.preset);
		const n = resolve(ref);
		if (n.type === "LIST") {
			const out = readList(n, {
				categories: args.categories ?? preset?.categories,
				detail: args.detail ?? preset?.detail,
				groupBy: args.group_by ?? preset?.group_by,
				includeChecked: args.include_checked ?? preset?.include_checked,
			});
			return withMeta(n, presetName ? { ...out, preset: presetName } : out);
		}
		const text = getModel().noteText(n);
		const out = { id: n.id, text, title: n.title ?? "", type: "note" };
		const cut = text.length > READ_NOTE_CHARS && !args.full;
		return withMeta(
			n,
			cut
				? {
						...out,
						chars: text.length,
						text: text.slice(0, READ_NOTE_CHARS),
						truncated: true,
					}
				: out,
		);
	},
});

/** Whether a date falls outside [after, before) (an unknown date never does). */
function outsideRange(
	date: Date | undefined,
	after: Date | undefined,
	before: Date | undefined,
): boolean {
	return (
		date !== undefined &&
		((after !== undefined && date < after) ||
			(before !== undefined && date >= before))
	);
}

/** A stretch of a note's text around the first word of the query, on one line. */
function snippetFor(body: string, query: string): string | undefined {
	const lower = body.toLowerCase();
	const at = Math.min(
		...query
			.toLowerCase()
			.split(/\s+/)
			.filter(Boolean)
			.map((w) => lower.indexOf(w))
			.filter((x) => x >= 0),
	);
	return Number.isFinite(at)
		? body
				.slice(Math.max(0, at - SNIPPET_BEFORE), at + SNIPPET_AFTER)
				.replaceAll("\n", " / ")
		: undefined;
}

export const keepSearch = defineTool({
	description:
		"Find notes and lists by words (titles, note text, list items; plurals and case don't matter) and/or filters. A list's " +
		"matching_items are on it now, matching_checked_off were checked off before. Dates are " +
		"2026-11-30 or relative like 7d. For 'is X on my list', keep_find_item is better.",
	name: "keep_search",
	props: {
		archived: boolean("true, false, or omit for both."),
		color: string(),
		created_after: string(),
		created_before: string(),
		label: string(),
		limit: integer(),
		pinned: boolean(),
		text: string(),
		trashed: boolean("Search the trash instead."),
		type: oneOf(["note", "list"]),
		updated_after: string(),
		updated_before: string(),
	},
	run(args) {
		const passes = searchFilters(args);
		const matcher = args.text ? textMatcher(args.text) : undefined;
		const found = getModel()
			.top({ archived: args.archived, trashed: args.trashed })
			.filter(passes)
			.flatMap((n) => {
				const row = withMeta(n, summarize(n));
				if (!matcher) {
					return [row];
				}
				const hit = matcher(n);
				return hit ? [{ ...row, ...hit }] : [];
			});
		return found.slice(0, positiveOr(args.limit, SEARCH_LIMIT));
	},
});

interface SearchFilterArgs {
	color?: string;
	created_after?: string;
	created_before?: string;
	label?: string;
	pinned?: boolean;
	type?: "list" | "note";
	updated_after?: string;
	updated_before?: string;
}

/** Whether a note passes keep_search's filters (dates, type, label, color, pinned). */
function searchFilters(args: SearchFilterArgs): (n: KeepNode) => boolean {
	const date = (value: string | undefined) =>
		value ? parseDateArg(value) : undefined;
	const createdAfter = date(args.created_after);
	const createdBefore = date(args.created_before);
	const updatedAfter = date(args.updated_after);
	const updatedBefore = date(args.updated_before);
	const { label } = args;
	const color = args.color ? colorValue(args.color) : undefined;
	return (n) =>
		!outsideRange(
			parseTime(n.timestamps?.created),
			createdAfter,
			createdBefore,
		) &&
		!outsideRange(
			parseTime(n.timestamps?.userEdited ?? n.timestamps?.updated),
			updatedAfter,
			updatedBefore,
		) &&
		(!args.type || n.type === args.type.toUpperCase()) &&
		(!label || hasLabel(n, label)) &&
		(!color || colorOf(n) === color) &&
		(args.pinned === undefined || Boolean(n.isPinned) === args.pinned);
}

/**
 * Whether a note holds every word of the query (in its title, its text, or one list item, plurals and case aside):
 * undefined if not, else what to add to its row (the matching items, or a snippet of the text).
 */
function textMatcher(
	query: string,
): (n: KeepNode) => Record<string, unknown> | undefined {
	const wanted = new Set(key(query).split(" ").filter(Boolean));
	const holdsAll = (text: string | undefined) => {
		const have = new Set(key(text).split(" "));
		return [...wanted].every((w) => have.has(w));
	};
	return (n) => {
		const inTitle = holdsAll(n.title);
		if (n.type === "LIST") {
			const hits = getModel()
				.itemNodes(n)
				.filter(
					(i) => holdsAll(i.text) || score(query, i.text ?? "") >= ITEM_SCORE,
				);
			if (!hits.length) {
				return inTitle ? {} : undefined;
			}
			// Split, so a match checked off long ago doesn't read as on the list now.
			const texts = (checked: boolean) =>
				hits
					.filter((i) => isChecked(i) === checked)
					.map((i) => i.text ?? "")
					.slice(0, ITEMS_SHOWN);
			const open = texts(false);
			const done = texts(true);
			return {
				...(open.length ? { matching_items: open } : {}),
				...(done.length ? { matching_checked_off: done } : {}),
			};
		}
		const body = getModel().noteText(n);
		if (!inTitle && !holdsAll(body)) {
			return undefined;
		}
		const snippet = snippetFor(body, query);
		return snippet ? { snippet } : {};
	};
}

export const keepFindItem = defineTool({
	description:
		"Is something on a list? Finds list items by partial or fuzzy text across every list (or one): 'brown sugar' finds " +
		"'Domino dark brown sugar'. on_a_list_now answers the question; matches with checked: true were bought or done earlier " +
		"and are NOT on the list now.",
	name: "keep_find_item",
	props: { include_checked: boolean(), query: string(), title: NOTE_ARG },
	required: ["query"],
	run(args) {
		const lists = args.title
			? [resolve(args.title)]
			: getModel().top({ archived: false });
		const matches = lists
			.filter((l) => l.type === "LIST")
			.flatMap((list) =>
				getModel()
					.itemNodes(list)
					.filter((i) => args.include_checked !== false || !i.checked)
					.map((i) => ({
						checked: isChecked(i),
						item: i.text,
						list: list.title,
						score: Math.round(score(args.query, i.text) * 100) / 100,
					})),
			)
			.filter((m) => m.score >= FIND_SCORE)
			.sort(
				(x, y) => Number(x.checked) - Number(y.checked) || y.score - x.score,
			);
		return {
			matches: matches.slice(0, FIND_SHOWN),
			on_a_list_now: matches.some((m) => !m.checked),
			query: args.query,
			...(matches.some((m) => m.checked)
				? {
						hint: "checked: true means done or bought earlier, not on the list now",
					}
				: {}),
		};
	},
});

export const keepActivity = defineTool({
	description:
		`Recent Keep activity: items checked off, added, unchecked or deleted, and notes edited, in the last N days (default ${String(ACTIVITY_DAYS)}). ` +
		"Item activity is only known from when tracking began (tracking_since).",
	name: "keep_activity",
	props: { days: number(), title: NOTE_ARG },
	run(args) {
		const days = positiveOr(args.days, ACTIVITY_DAYS);
		const cut = new Date(Date.now() - days * DAY_MS);
		const only = args.title ? resolve(args.title) : undefined;
		const model = getModel();
		const recent = getActivity()
			.read(cut)
			.filter((e) => !only || e.list_id === only.id);
		// Lists since trashed or deleted only crowd out the live ones (and read as if they were still there).
		const events = recent.filter((e) => onLiveList(e.list_id)).reverse();
		const out: Record<string, unknown> = { days };
		for (const [event, heading] of EVENT_HEADINGS) {
			const rows = events
				.filter((e) => e.event === event)
				.map((e) => ({
					item: e.item,
					list: e.list,
					when: activityTime(e),
					...(e.by === "claude" ? { via: "Claude" } : {}),
				}));
			if (rows.length) {
				out[heading] = rows.slice(0, ACTIVITY_SHOWN);
			}
		}
		const hidden = recent.length - events.length;
		if (hidden) {
			out.left_out = `${String(hidden)} on lists now in the trash or deleted`;
		}
		out.notes_edited = (only ? [only] : model.top())
			.filter(
				(n) => (parseTime(n.timestamps?.userEdited) ?? new Date(0)) >= cut,
			)
			.map((n) => ({
				title: n.title?.length ? n.title : peek(n, UNTITLED_CHARS),
				type: (n.type ?? "").toLowerCase(),
				when: localTime(n.timestamps?.userEdited),
			}))
			.sort(descending((n) => n.when ?? ""))
			.slice(0, EDITED_NOTES_SHOWN);
		out.tracking_since = localTime(model.since);
		out.times_in = TIME_ZONE;
		out.hint =
			"Keep doesn't store when list items change, so item times are when a sync noticed the change (exact for changes made through Claude).";
		return out;
	},
});

/** When an activity event happened: exact for Claude's changes, else between two syncs (one time if they agree). */
function activityTime(e: ActivityEvent): string | undefined {
	const at = localTime(e.t);
	const after = e.by === "claude" || !e.after ? undefined : localTime(e.after);
	return after && after !== at ? `between ${after} and ${at ?? "?"}` : at;
}

/**
 * The item of a group bought most often, counting its repeats in any amount ("2 small trash bags", "Small trash
 * bags x2"), and how often; the most recently checked of those tied.
 */
function mostBought(group: NonEmpty<KeepNode>): {
	count: number;
	item: KeepNode;
} {
	const count = (item: KeepNode) =>
		group.filter((i) => sameItem(i.text, item.text)).length;
	const best = Math.max(...group.map(count));
	return {
		count: best,
		item: latest(nonEmpty(group.filter((i) => count(i) === best)) ?? group),
	};
}

/** Whether a list is still in Keep, outside the trash. */
function onLiveList(id: string): boolean {
	const list = getModel().nodes.get(id);
	return list !== undefined && !trashed(list);
}

export const keepUsuals = defineTool({
	description:
		"What the user buys again and again (repeats among a list's checked-off items) that isn't on the list now: for \"add the usual\" " +
		'or "what am I forgetting". Default list: shopping.',
	name: "keep_usuals",
	props: { limit: integer(), title: NOTE_ARG },
	run(args) {
		const list = needList(resolve(args.title ?? "shopping"));
		const items = getModel().itemNodes(list);
		const open = items.filter((i) => !i.checked).map((i) => i.text);
		// repeats of an item among the checked ones, grouped loosely (amounts, sizes and emoji aside); a group is on the
		// list when any of its texts is, by sameItem's stricter rule
		const checked = items.filter((i) => i.checked);
		const groups = new Map<string, NonEmpty<KeepNode>>();
		for (const item of checked) {
			const group = repeatKey(item.text);
			const seen = groups.get(group);
			if (seen) {
				seen.push(item);
			} else {
				groups.set(group, [item]);
			}
		}
		const times = [...groups.values()].map((group) => {
			const { count, item } = mostBought(group);
			return {
				// how often that item itself was bought: "Large trash bags" once doesn't count toward "Small trash bags"
				count,
				text: (item.text ?? "").trim(),
				texts: group.map((i) => i.text ?? ""),
			};
		});
		const onList = ({ texts }: { texts: string[] }) =>
			texts.some((t) => open.some((o) => sameItem(o, t)));
		const usuals = times
			.filter((g) => !onList(g) && g.count >= USUAL_TIMES)
			.sort((x, y) => y.count - x.count)
			.slice(0, positiveOr(args.limit, USUALS_SHOWN))
			.map(({ count, text }) => ({ item: text, times: count }));
		const alreadyOn = times
			.filter((g) => onList(g) && g.count >= USUAL_TIMES)
			.map(({ text }) => text)
			.sort();
		return {
			list: list.title,
			not_listed_because_already_on: alreadyOn.slice(0, ALREADY_ON_SHOWN),
			usuals,
		};
	},
});
