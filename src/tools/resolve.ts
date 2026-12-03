/** Finding the note or list item someone means, by id, title, preset or what the user calls it. */
import { Ambiguous, KeepError, NotFound } from "../core/errors.ts";
import { quote } from "../core/util.ts";
import { isChecked, type KeepNode, trashed } from "../keep/nodes.ts";
import { closeMatches, ratio } from "../match/difflib.ts";
import {
	bestMatch,
	doneState,
	type NonEmpty,
	POSSESSIVE,
	sameTitle,
	singular,
	stateNoun,
	words,
} from "../match/words.ts";
import { getActivity, getModel } from "../state.ts";
import { presetNamed } from "./presets.ts";

/** How many of a list's items a peek shows, and how much text in all. */
const PEEK_ITEMS = 4;
const PEEK_CHARS = 60;
/** How close a title's spelling must be to count as a "close" match. */
const CLOSE_TITLE = 0.8;
/** How many candidates an ambiguous name lists, and how much of each it shows. */
const CANDIDATES_SHOWN = 8;
const CANDIDATE_PEEK = 40;
/** How many close titles a "no note matches" message suggests, and how close they must be. */
const SUGGESTIONS = 4;
const SUGGESTION_CUTOFF = 0.6;
/** Other words the user might use for a list's name. */
const SYNONYMS = new Map([
	["groceries", "shopping"],
	["grocery", "shopping"],
	["store", "shopping"],
	["supermarket", "shopping"],
	["task", "to do"],
	["tasks", "to do"],
	["to-do", "to do"],
	["to-dos", "to do"],
	["todo", "to do"],
	["todos", "to do"],
]);
/** How good a kind of match is across pools: an exact title and the same words count alike. */
const KIND_RANK: Record<MatchKind, number> = {
	close: 2,
	exact: 0,
	same: 0,
	within: 1,
};

/** How a title matched a name, best first: the exact title, the same words, all the words, or a close spelling. */
type MatchKind = "close" | "exact" | "same" | "within";

/** Of the same item several times: an unchecked one, else the one checked off most recently. */
export function latest(items: NonEmpty<KeepNode>): KeepNode {
	const open = items.find((i) => !i.checked);
	if (open) {
		return open;
	}
	const when = getActivity().checkedAt(items);
	return items.reduce((best, i) =>
		(when.get(i.id) ?? "") > (when.get(best.id) ?? "") ? i : best,
	);
}

export function needList(n: KeepNode): KeepNode {
	if (n.type !== "LIST") {
		throw new KeepError(
			`${quote(n.title)} is a note, not a checklist (keep_convert can turn it into one).`,
		);
	}
	return n;
}

/** The first few items of a list, or the start of a note. */
export function peek(n: KeepNode, size = PEEK_CHARS): string {
	if (n.type === "NOTE") {
		return getModel().noteText(n).slice(0, size);
	}
	return getModel()
		.itemNodes(n)
		.slice(0, PEEK_ITEMS)
		.map((i) => i.text ?? "")
		.join(" / ")
		.slice(0, size);
}

/**
 * One item of a list by its id or text: an exact match among all its items (unchecked first, or only one state if
 * asked), else a close one among the unchecked, then the checked. `among` limits it to some items, the others not
 * looked at at all. Candidates that are the same item ("Lettuce" eight times among the checked) count as one.
 */
export function pick(
	list: KeepNode,
	ref: string,
	options: { among?: (item: KeepNode) => boolean; checked?: boolean } = {},
): KeepNode {
	const { checked } = options;
	const items = getModel()
		.itemNodes(list)
		.filter(options.among ?? (() => true));
	const byId = items.find(
		(i) => i.id === ref && (checked === undefined || isChecked(i) === checked),
	);
	if (byId) {
		return byId;
	}
	return bestMatch(items, ref, (i) => i.text ?? "", {
		noun: stateNoun("item", checked),
		pickAmong: latest,
		place: quote(list.title),
		state: doneState(isChecked, checked),
	});
}

/**
 * The one note `ref` names: an id, a title, a preset name, or what the user calls it ("my shopping list", "groceries").
 * Current notes win over archived ones; `restoring` looks in the trash too, first. Several equally good matches are
 * refused with the candidates.
 */
export function resolve(
	ref: string | undefined,
	options: { restoring?: boolean } = {},
): KeepNode {
	if (!ref?.trim()) {
		throw new KeepError(
			"Name the note (its title, what the user calls it, or its id).",
		);
	}
	const model = getModel();
	const byId = model.nodes.get(ref.trim());
	if (byId?.parentId === "root") {
		if (trashed(byId) && !options.restoring) {
			throw new NotFound(
				`${quote(byId.title)} is in Keep's trash (keep_update_note with trashed: false restores it).`,
			);
		}
		return byId;
	}
	const current = model.top({ archived: false });
	const archived = model.top({ archived: true });
	const found = findNote(
		ref,
		options.restoring
			? [model.top({ trashed: true }), current, archived]
			: [current, archived],
	);
	if (found) {
		return found;
	}
	if (!words(ref).length) {
		throw new Ambiguous(
			`Which list? The lists: ${JSON.stringify(currentLists())}`,
		);
	}
	const titles = [...current, ...archived].flatMap((n) =>
		n.title ? [n.title.toLowerCase()] : [],
	);
	const close = closeMatches(
		ref.trim().toLowerCase(),
		titles,
		SUGGESTIONS,
		SUGGESTION_CUTOFF,
	);
	throw new NotFound(
		`No note matches ${quote(ref)}.` +
			(close.length ? ` Close titles: ${JSON.stringify(close)}.` : "") +
			` The lists: ${JSON.stringify(currentLists())}. keep_list shows every note.`,
	);
}

/** A note or list in a sentence: its title (or the start of an untitled one), id, type, and whether it's archived. */
export function summarize(n: KeepNode): Record<string, unknown> {
	return {
		id: n.id,
		title: n.title ?? "",
		type: (n.type ?? "NOTE").toLowerCase(),
		...(n.title ? {} : { untitled: peek(n) }),
		...(n.isArchived ? { archived: true } : {}),
	};
}

function currentLists(): Record<string, unknown>[] {
	return getModel()
		.top({ archived: false })
		.filter((n) => n.type === "LIST")
		.map((l) => ({
			id: l.id,
			title: l.title,
			unchecked: getModel()
				.itemNodes(l)
				.filter((i) => !i.checked).length,
		}));
}

/**
 * The one note a name means, searching the pools in order. A better kind of match wins over a pool order ("shopping
 * old" matching a trashed title exactly beats a close spelling of a current one); then the earlier pool wins.
 */
function findNote(ref: string, pools: KeepNode[][]): KeepNode | undefined {
	for (const name of namesToTry(ref)) {
		const matches = pools
			.map((pool) => match(pool, name))
			.filter((m) => m.found.length);
		const [best] = [...matches].sort(
			(a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind],
		); // stable: earlier pools first
		if (!best) {
			continue;
		}
		const [only, other] = best.found;
		if (only && !other) {
			return only;
		}
		// "shopping" within "Shopping" and "Costco shopping": the shortest title is the plain one
		const [shortest, next] = [...best.found].sort(
			(a, b) => words(a.title).length - words(b.title).length,
		);
		if (
			best.kind === "within" &&
			shortest &&
			words(shortest.title).length < words(next?.title).length
		) {
			return shortest;
		}
		const candidates = best.found
			.slice(0, CANDIDATES_SHOWN)
			.map((f) => ({ ...summarize(f), preview: peek(f, CANDIDATE_PEEK) }));
		throw new Ambiguous(
			`${quote(ref)} could be several notes; ask the user which, or pass one's id. Candidates: ${JSON.stringify(candidates)}`,
		);
	}
	return undefined;
}

function match(
	notes: KeepNode[],
	name: string,
): { found: KeepNode[]; kind: MatchKind } {
	const sing = (xs: string[]) => xs.map(singular);
	const asked = words(name);
	const byWords: [MatchKind, (n: KeepNode) => boolean][] = [
		["same", (n) => words(n.title).join(" ") === asked.join(" ")],
		["same", (n) => words(n.title).join("") === asked.join("")], // "todo" is "To do"
		["same", (n) => sing(words(n.title)).join(" ") === sing(asked).join(" ")],
		[
			"within",
			(n) => sing(asked).every((w) => sing(words(n.title)).includes(w)),
		],
		[
			"close",
			(n) =>
				Boolean(n.title) &&
				ratio(words(n.title).join(" "), asked.join(" ")) >= CLOSE_TITLE,
		],
	];
	const tries: [MatchKind, (n: KeepNode) => boolean][] = [
		["exact", (n) => sameTitle(n.title, name)],
		["exact", (n) => sameTitle(n.title, name.trim().replace(POSSESSIVE, ""))],
		...(asked.length ? byWords : []), // a name of filler words only ("my list") matches by title alone
	];
	for (const [kind, test] of tries) {
		const found = notes.filter(test);
		if (found.length) {
			return { found, kind };
		}
	}
	return { found: [], kind: "close" };
}

/** The names to look a note up by: a preset's title (when the name is a preset's), as given, then with synonyms swapped in. */
function namesToTry(ref: string): string[] {
	const bare = ref.trim().replace(POSSESSIVE, "");
	const preset = presetNamed(ref);
	const swapped = bare
		.split(/\s+/)
		.map((w) => SYNONYMS.get(w.toLowerCase()) ?? w)
		.join(" ");
	return [
		...(preset ? [preset.title] : []),
		ref,
		...(swapped.toLowerCase() === bare.toLowerCase() ? [] : [swapped]),
	];
}
