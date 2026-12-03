/** Pure text matching: what makes two names or items "the same", and how close they are. */
import { Ambiguous, NotFound } from "../core/errors.ts";
import { byCodePoint, quote } from "../core/util.ts";
import { ratio } from "./difflib.ts";

/** Words that don't help tell notes apart ("my shopping list" is "shopping"). */
const FILLER = new Set([
	"a",
	"google",
	"keep",
	"list",
	"lists",
	"my",
	"note",
	"notes",
	"our",
	"the",
]);
/** Letters and digits in any script ("молоко", "牛乳"), plus apostrophes inside words. */
const WORD = /[\p{L}\p{N}']+/gu;
/** The words of an item's key: letters and digits in any script. */
const KEY_PART = /[\p{L}\p{N}]+/gu;
/** Emoji and other symbols, which tell apart items that are otherwise the same ("🎂 Mom" isn't "🎁 Mom"). */
const EMOJI = /[\p{Extended_Pictographic}\p{So}]/gu;
/** "my", "the" or "our" at the start of a name. */
export const POSSESSIVE = /^\s*(my|the|our)\s+/i;
const ARTICLES = /^\s*(?:(?:the|a|an|some|my|our|more)\s+)+/i;
/** The end of a word, accented letters included (JS's \b only knows ASCII). */
const END = "(?![\\p{L}\\p{N}_])";
/** A number as an amount: "2", "1.5", "1/2", "1⁄2", "½", "1½", "2-3". Not a percentage ("2% milk"). */
const QUANTITY =
	"(?:\\d*\\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\\d+(?:[./⁄]\\d+)?(?:\\s*(?:-|–|to|or)\\s*\\d+(?:[./⁄]\\d+)?)?(?![\\d./⁄]|\\s*%))";
const NUM = `(?:${QUANTITY}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a few|few|couple(?: of)?|half(?: a)?|a dozen|dozen|several|some|more)`;
const UNIT =
	"(?:dozen|lbs?|pounds?|oz|ounces?|gallons?|gal|quarts?|qt|pints?|liters?|litres?|l|ml|kg|g|grams?|bags?|boxe?s?|cans?|jars?|bottles?|packs?|packages?|pkgs?|bunche?s?|heads?|loave?s?|loaf|cartons?|containers?|tubs?|rolls?|sticks?|cases?|pieces?|pcs?|bars?|bulbs?|cloves?|ears?|slices?|cups?|tbsps?|tablespoons?|tsps?|teaspoons?)";
/** A size after an amount, which a recipe adds but the shopping list doesn't ("3 large eggs" are eggs). */
const SIZE = "(?:extra[- ]large|large|medium|small|jumbo)";
/** A size at the start of an item's key ("large egg"). */
const LEADING_SIZE = new RegExp(`^${SIZE}\\s+`, "u");
/**
 * An amount at the start: "2 gallons of", "a dozen", "bag of", "12-pack of", "2-3", "½ cup", "2lb", "3 large". A
 * size only counts after an amount, so "Large trash bags" keeps its name.
 */
function leadingAmount(options: {
	/** Take a size after the amount as part of it ("3 large" eggs). */
	dropSize: boolean;
}): RegExp {
	const size = options.dropSize ? `(?:${SIZE}${END}\\s*)?` : "";
	return new RegExp(
		`^\\s*(?:(?:${QUANTITY}${UNIT}${END}\\.?\\s*${size}|${NUM}${END}[\\s-]*${size}(?:${UNIT}${END}\\.?\\s*${size})?)\\s*(?:of${END}\\s*)?|${UNIT}\\s+of\\s+)+`,
		"iu",
	);
}
const LEADING_AMOUNT = leadingAmount({ dropSize: true });
/** The same, leaving any size in place ("2 large eggs" is "large eggs"), for items whose name has a size. */
const LEADING_AMOUNT_KEEP_SIZE = leadingAmount({ dropSize: false });
/**
 * An amount at the end: "x2", "2x", "2 lb", "12-pack". Not a bare number, which is as often part of the name ("iPhone 15",
 * "Room 2") as an amount (the Python version took it as an amount); not a dimension ("Lumber 2 x 4"); and not one
 * "case" after a model number ("iPhone 15 case"), though "2 cases" and "1 case" are amounts.
 */
const TRAILING_AMOUNT = new RegExp(
	`\\s+(?:(?<!\\d\\s*)x\\s*${QUANTITY}|${QUANTITY}\\s*x|1[\\s-]*case${END}|${QUANTITY}[\\s-]*(?!case${END})${UNIT}${END}\\.?)\\s*$`,
	"iu",
);
/** A count before an item: "2x milk", "2 x 12-pack", "2 x 400g". Not a dimension ("2 x 4 studs": a bare number after). */
const TIMES = new RegExp(
	`^\\s*${QUANTITY}\\s*x\\s+(?!${QUANTITY}${END}(?![\\s-]*${UNIT}${END}))`,
	"iu",
);
/** At or above this, a fuzzy score counts as a match. */
const MATCH_SCORE = 0.75;
/** An item holding every word asked for, and one whose every word was asked for (less: the ask said more). */
const CONTAINS_SCORE = 0.9;
const CONTAINED_SCORE = 0.85;
/** Taken off for each word one has that the other lacks, up to MAX_PENALIZED_WORDS of them. */
const EXTRA_WORD_PENALTY = 0.02;
const MAX_PENALIZED_WORDS = 5;
/** A close spelling scores its similarity, a little under a containment. */
const FUZZY_WEIGHT = 0.9;
/** A best fuzzy match must lead the next one by this much to be picked over it. */
const CLEAR_LEAD = 0.08;
/** How many candidates an "ambiguous" message shows. */
const SHOWN = 8;

/** How bestMatch names what it looks for and where, and chooses among candidates that are the same item. */
export interface MatchContext<T> {
	noun: string;
	pickAmong: (same: NonEmpty<T>) => T;
	place: string;
	/**
	 * Which candidates count: `only` those in a state (unchecked ones, say: an exact match in the other state is
	 * NotFound, as it's already as asked), or those in a state first (`prefer`), the rest after. Default: all alike.
	 */
	state?:
		{ only: (candidate: T) => boolean } | { prefer: (candidate: T) => boolean };
}
/** An array with at least one element (the matches bestMatch hands to pickAmong always have one). */
export type NonEmpty<T> = [T, ...T[]];

/**
 * The one candidate that `asked` names: an exact match first (see exactMatches), else one clear fuzzy best, looking
 * at the candidates `state` puts first, then (with `prefer`) the rest. Candidates that are the same item count as
 * one; `pickAmong` chooses between them.
 */
export function bestMatch<T>(
	candidates: T[],
	asked: string,
	textOf: (candidate: T) => string,
	what: MatchContext<T>,
): T {
	if (!key(query(asked))) {
		throw new NotFound(`Name the ${what.noun} to look for in ${what.place}.`);
	}
	const { first, strict } = unpack(what.state);
	const exact = exactMatches(candidates, asked, textOf, {
		inState: first,
		place: what.place,
	});
	if (exact && (exact.inState || !strict)) {
		return what.pickAmong(exact.matches);
	}
	if (exact) {
		throw new NotFound(
			`${quote(textOf(exact.matches[0]))} in ${what.place} isn't one of the ${what.noun}s.`,
		);
	}
	const pools = [
		candidates.filter(first),
		strict ? [] : candidates.filter((c) => !first(c)),
	];
	for (const pool of pools) {
		const groups = fuzzyGroups(pool, asked, textOf);
		const [best, next] = groups;
		if (!best) {
			continue;
		}
		if (!next || best.score - next.score >= CLEAR_LEAD) {
			return what.pickAmong(best.members);
		}
		const shown = groups.slice(0, SHOWN).map((g) => textOf(g.members[0]));
		throw new Ambiguous(
			`${quote(asked)} could be several ${what.noun}s in ${what.place}: ${JSON.stringify(shown)}. Ask the user which, or pass one of these texts exactly.`,
		);
	}
	throw new NotFound(
		`No ${what.noun} in ${what.place} matches ${quote(asked)}.`,
	);
}

/** Items in name order, amounts aside ("bananas", "2 dozen eggs", "4 lemons"), then by their whole text. */
export function byItemName(
	a: string | undefined,
	b: string | undefined,
): number {
	const lower = (t: string | undefined) => (t ?? "").toLowerCase();
	return (
		byCodePoint(itemKey(a) || lower(a), itemKey(b) || lower(b)) ||
		byCodePoint(lower(a), lower(b))
	);
}

/**
 * The state option for things that are done or not (checked items, lines marked done): `done` asked for means only
 * those; none asked for means the ones not done first.
 */
export function doneState<T>(
	isDone: (candidate: T) => boolean,
	done: boolean | undefined,
): MatchContext<T>["state"] {
	return done === undefined
		? { prefer: (c) => !isDone(c) }
		: { only: (c) => isDone(c) === done };
}

/**
 * Whether two texts' emoji don't tell them apart: they're the same, or one has none ("milk" is "🥛 Milk", but
 * "🎂 Mom" isn't "🎁 Mom").
 */
export function emojiAgree(
	a: string | undefined,
	b: string | undefined,
): boolean {
	const [x, y] = [emojiOf(a), emojiOf(b)];
	return !x || !y || x === y;
}

/**
 * A candidate `asked` names exactly (see exactMatches), if any: none when it matches nothing exactly, or exactly
 * matches different items.
 */
export function exactly<T>(
	candidates: T[],
	asked: string,
	textOf: (candidate: T) => string,
): T | undefined {
	try {
		return exactMatches(candidates, asked, textOf, {
			inState: () => true,
			place: "",
		})?.matches[0];
	} catch (error) {
		if (error instanceof Ambiguous) {
			return undefined;
		}
		throw error;
	}
}

/**
 * An item's exact identity: its text, case, plurals and punctuation aside but amounts kept, with its emoji ("🎂 Mom"
 * and "🎁 Mom" are two items). For telling apart candidates that are otherwise alike, and exact repeats (clearing
 * duplicates); counting an item's looser repeats (keep_usuals) uses repeatKey.
 */
export function identity(text: string | undefined): string {
	return `${key(text)}|${emojiOf(text)}`;
}

/** An item's key without its amount: "2 gallons of milk", "Milk x2" and "Eggs (2 dozen)" are milk and egg. */
export function itemKey(
	text: string | undefined,
	options: { keepSize?: boolean } = {},
): string {
	const bare = (text ?? "")
		.normalize("NFC") // the amount patterns' word ends don't know combining marks
		.replace(/\([^)]*\)/g, " ")
		.replace(TRAILING_AMOUNT, "")
		.replace(TIMES, "")
		.replace(ARTICLES, "")
		.replace(options.keepSize ? LEADING_AMOUNT_KEEP_SIZE : LEADING_AMOUNT, "");
	return key(bare) || key(text);
}

/**
 * What makes two items "the same": case, accents, spacing, punctuation and plurals aside ("Bananas" is "banana").
 * Emoji aside too ("🥛 Milk" is milk; emojiAgree tells "🎂 Mom" from "🎁 Mom"). Text with no words at all (an emoji)
 * is its own key, so it never matches everything else like it.
 */
export function key(text: string | undefined): string {
	const plain = fold(text).replaceAll("'", "");
	const parts = [...plain.matchAll(KEY_PART)].map((m) => singular(m[0]));
	return parts.length ? parts.join(" ") : plain.trim().replace(/\s+/g, " ");
}

/** The array, if it has anything in it. */
export function nonEmpty<T>(xs: T[]): NonEmpty<T> | undefined {
	const [first, ...rest] = xs;
	return first === undefined ? undefined : [first, ...rest];
}

/** What someone said, without the articles: "the lettuce" is "lettuce". */
export function query(text: string): string {
	return text.replace(ARTICLES, "").trim() || text;
}

/**
 * A key for counting an item's repeats: looser than sameItem, with amounts, sizes and emoji all aside ("Large eggs",
 * "2 small eggs" and "🥚 Eggs" count as one), so nothing sameItem joins is split.
 */
export function repeatKey(text: string | undefined): string {
	return itemKey(text).replace(LEADING_SIZE, "");
}

/**
 * Whether two items are the same item, amounts aside ("2 gallons of milk" is "🥛 Milk"). Not transitive ("eggs" is
 * both "2 large eggs" and "2 small eggs", which aren't each other), so it can't group items: group by repeatKey.
 */
export function sameItem(
	a: string | undefined,
	b: string | undefined,
): boolean {
	// sizes aside ("3 large eggs" are eggs), or kept for an item named by its size ("2 large eggs" are "Large eggs");
	// two that both give a size must give the same one ("1 large bag of ice" isn't "1 small bag of ice")
	const sized = (t: string | undefined) => itemKey(t, { keepSize: true });
	const bothSized = sized(a) !== itemKey(a) && sized(b) !== itemKey(b);
	const alike =
		sized(a) === sized(b) || (!bothSized && itemKey(a) === itemKey(b));
	return alike && emojiAgree(a, b);
}

/** Whether two titles are the same, case and surrounding spaces aside. */
export function sameTitle(
	a: string | undefined,
	b: string | undefined,
): boolean {
	return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

/** Whether a line says more than its item: an amount, or a note in brackets ("2 gallons of milk", "Eggs (for Sam)"). */
export function saysMore(line: string): boolean {
	return itemKey(line) !== key(query(line));
}

/** How well `text` matches what someone asked for, from 0 to 1. */
export function score(asked: string, text: string | undefined): number {
	const q = key(query(asked));
	const t = key(text);
	if (!q || !t) {
		return 0;
	}
	if (!emojiAgree(asked, text)) {
		return 0;
	}
	if (q === t || sameItem(asked, text)) {
		return 1;
	}
	const askedWords = new Set(q.split(" "));
	const textWords = new Set(t.split(" "));
	const penalty = (extra: number) =>
		EXTRA_WORD_PENALTY * Math.min(extra, MAX_PENALIZED_WORDS);
	if ([...askedWords].every((w) => textWords.has(w))) {
		return CONTAINS_SCORE - penalty(textWords.size - askedWords.size); // "brown sugar" in "dark brown sugar"
	}
	if ([...textWords].every((w) => askedWords.has(w))) {
		return CONTAINED_SCORE - penalty(askedWords.size - textWords.size); // "eggs" asked as "free range eggs"
	}
	const r = ratio(q, t);
	return r >= MATCH_SCORE ? r * FUZZY_WEIGHT : 0;
}

/**
 * A word's singular, as far as it matters for matching: both forms of a word give the same result, even where that
 * isn't the real singular ("cookies" and "cookie" are both "cooky"; "shoes" and "shoe" are both "sho").
 */
export function singular(word: string): string {
	if (word.length > 4 && word.endsWith("ies")) {
		return word.slice(0, -3) + "y";
	}
	if (word.length > 4 && word.endsWith("ie")) {
		return word.slice(0, -2) + "y";
	}
	if (word.length > 3 && word.endsWith("oe")) {
		return word.slice(0, -1);
	}
	if (word.length > 4 && /(ches|shes|xes|oes|sses)$/.test(word)) {
		return word.slice(0, -2);
	}
	if (word.length > 3 && word.endsWith("s") && !/(ss|us|is)$/.test(word)) {
		return word.slice(0, -1);
	}
	return word;
}

/** "item", or "checked item"/"unchecked item" when only one state counts (`kinds` names them: open, then done). */
export function stateNoun(
	noun: string,
	done: boolean | undefined,
	kinds: [string, string] = ["unchecked", "checked"],
): string {
	return done === undefined ? noun : `${done ? kinds[1] : kinds[0]} ${noun}`;
}

/** The words of a name that matter. */
export function words(text: string | undefined): string[] {
	return tokens(text).filter((w) => !FILLER.has(w));
}

/** The emoji (and other symbols) in a text, in order of first use. */
function emojiOf(text: string | undefined): string {
	return [...new Set((text ?? "").match(EMOJI))].join("");
}

/**
 * The candidates `asked` names exactly, all of them one item (maybe several times): by its text, emoji included; by
 * its key, emoji aside unless both have some; or as the same item, amounts aside. Each way is tried for candidates
 * in the wanted state first: an old checked "Milk" doesn't stand in for an unchecked "2 gallons of milk". Only when
 * none of them finds one in that state is a match in the other state returned (`inState: false`). Ambiguous where
 * the way that settles it finds different items.
 */
function exactMatches<T>(
	candidates: T[],
	asked: string,
	textOf: (candidate: T) => string,
	what: { inState: (candidate: T) => boolean; place: string },
): undefined | { inState: boolean; matches: NonEmpty<T> } {
	const wanted = key(query(asked));
	const tiers = [
		(c: T) => identity(textOf(c)) === identity(query(asked)),
		(c: T) => key(textOf(c)) === wanted && emojiAgree(textOf(c), asked),
		(c: T) => sameItem(textOf(c), asked),
	];
	const oneItem = (found: NonEmpty<T>): NonEmpty<T> => {
		if (new Set(found.map((c) => identity(textOf(c)))).size === 1) {
			return found;
		}
		const options = [...new Set(found.map(textOf))].slice(0, SHOWN);
		throw new Ambiguous(
			`${quote(asked)} could be ${JSON.stringify(options)} in ${what.place}. Ask the user which, or pass one of these texts exactly.`,
		);
	};
	for (const tier of tiers) {
		const usable = nonEmpty(
			candidates.filter((c) => tier(c) && what.inState(c)),
		);
		if (usable) {
			return { inState: true, matches: oneItem(usable) };
		}
	}
	for (const tier of tiers) {
		const found = nonEmpty(candidates.filter(tier));
		if (found) {
			return { inState: false, matches: oneItem(found) };
		}
	}
	return undefined;
}

/** Text with case, accents and curly apostrophes aside: "Café’s" is "cafe's". */
function fold(text: string | undefined): string {
	return (text ?? "")
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replaceAll("’", "'");
}

/** The candidates whose text a fuzzy score puts at or above MATCH_SCORE, grouped by identity, best first. */
function fuzzyGroups<T>(
	candidates: T[],
	asked: string,
	textOf: (candidate: T) => string,
): { members: NonEmpty<T>; score: number }[] {
	const groups = new Map<string, { members: NonEmpty<T>; score: number }>();
	for (const c of candidates) {
		const s = score(asked, textOf(c));
		if (s < MATCH_SCORE) {
			continue;
		}
		const id = identity(textOf(c));
		const group = groups.get(id);
		if (group) {
			group.members.push(c);
			group.score = Math.max(group.score, s);
		} else {
			groups.set(id, { members: [c], score: s });
		}
	}
	return [...groups.values()].sort((x, y) => y.score - x.score);
}

function tokens(text: string | undefined): string[] {
	return [...fold(text).matchAll(WORD)].map((m) => m[0].replace(/'s$/, ""));
}

/** A state option as the candidates to look at first, and whether the rest are out entirely. */
function unpack<T>(state: MatchContext<T>["state"]): {
	first: (candidate: T) => boolean;
	strict: boolean;
} {
	if (state === undefined) {
		return { first: () => true, strict: false };
	}
	return "only" in state
		? { first: state.only, strict: true }
		: { first: state.prefer, strict: false };
}
