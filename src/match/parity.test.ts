import { describe, expect, it } from "vitest";

import { aisle } from "./aisles.ts";
import { closeMatches, ratio } from "./difflib.ts";
import parity from "./fixtures/parity.json" with { type: "json" };
import { bareLine } from "./noteLines.ts";
import { itemKey, key, query, score } from "./words.ts";

/** The extra long and odd strings at the end of parity.key, which aren't in the closeMatches options. */
const EXTRA_STRINGS = 7;

/** Accented words, which the Python version broke apart ("café" was "caf") and this one folds ("cafe"). */
const ACCENTED = {
	"a éclair": "a eclair",
	aéclair: "aeclair",
	café: "cafe",
	"Café crème": "cafe creme",
	Jalapeño: "jalapeno",
};

/**
 * Where the TypeScript version means to differ: a bare trailing number isn't an amount ("iPhone 15"), nor is
 * "extra" ("extra virgin olive oil"), and accents fold away instead of splitting words.
 */
const INTENTIONAL = {
	aisle: { Jalapeño: "produce" },
	itemKey: {
		...ACCENTED,
		"a éclair": "eclair",
		// "extra" isn't an amount: extra virgin olive oil, extra firm tofu
		"extra virgin olive oil": "extra virgin olive oil",
		"milk 2": "milk 2",
		"Milk 2.5": "milk 2 5",
	},
	key: ACCENTED,
	/** Pairs the same once accents fold, or closer now that "éclair" is one word. */
	score: new Map([
		["aéclair|a éclair", 0.84],
		["a éclair|aéclair", 0.830769],
		["Cafe|café", 1],
		["café|Cafe", 1],
		["jalapeno|Jalapeño", 1],
		["Jalapeño|jalapeno", 1],
	]),
};

/** The Python version's answers over a made-up corpus (fixtures/parity.json), so matching keeps behaving the same. */
describe("parity with the Python version", () => {
	const table = (
		name: string,
		fn: (text: string) => string,
		want: Record<string, string>,
	) => {
		it(name, () => {
			for (const [input, expected] of Object.entries(want)) {
				expect([input, fn(input)]).toEqual([input, expected]);
			}
		});
	};
	table("key", key, { ...parity.key, ...INTENTIONAL.key });
	table("itemKey", itemKey, { ...parity.itemKey, ...INTENTIONAL.itemKey });
	table("query", query, parity.query);
	table("aisle", aisle, { ...parity.aisle, ...INTENTIONAL.aisle });
	table("bareLine", bareLine, parity.bareLine);

	it("score", () => {
		for (const [a, b, python] of parity.score as [string, string, number][]) {
			const want = INTENTIONAL.score.get(`${a}|${b}`) ?? python;
			expect([a, b, score(a, b)]).toEqual([a, b, expect.closeTo(want, 5)]);
		}
	});

	it("ratio", () => {
		for (const [a, b, want] of parity.ratio as [string, string, number][]) {
			expect([a, b, ratio(a, b)]).toEqual([a, b, expect.closeTo(want, 5)]);
		}
	});

	it("closeMatches", () => {
		const options = Object.keys(parity.key).slice(0, -EXTRA_STRINGS);
		for (const [word, want] of parity.closeMatches as [string, string[]][]) {
			expect([word, closeMatches(word, options, 4, 0.6)]).toEqual([word, want]);
		}
	});
});
