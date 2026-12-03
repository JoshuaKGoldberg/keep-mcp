import { describe, expect, it } from "vitest";

import { Ambiguous, NotFound } from "../core/errors.ts";
import {
	bestMatch,
	byItemName,
	emojiAgree,
	identity,
	itemKey,
	key,
	query,
	score,
} from "./words.ts";

describe(itemKey, () => {
	it.each([
		["2 gallons of milk", "milk"],
		["Milk x2", "milk"],
		["Eggs (2 dozen)", "egg"],
		["a dozen eggs", "egg"],
		["bag of onions", "onion"],
		["Ground beef 2 lb", "ground beef"],
		["2x paper towels", "paper towel"],
		["apple", "apple"],
		["iPhone 15", "iphone 15"],
		["Batteries x 4", "battery"],
	])("%s is %s", (text, want) => {
		expect(itemKey(text)).toBe(want);
	});
});

describe(query, () => {
	it("drops articles, but not a whole name", () => {
		expect(query("the lettuce")).toBe("lettuce");
		expect(query("the")).toBe("the");
	});
});

describe(score, () => {
	it("scores containment and close spellings", () => {
		expect(score("the lettuce", "Lettuce")).toBe(1);
		expect(score("eggs", "Eggs (2 dozen)")).toBe(1);
		expect(score("brown sugar", "Domino dark brown sugar")).toBeCloseTo(0.86);
		expect(score("milk", "bread")).toBe(0);
	});
});

describe(bestMatch, () => {
	const pickFrom = (texts: string[], asked: string) =>
		bestMatch(texts, asked, (t) => t, {
			noun: "item",
			pickAmong: ([first]) => first,
			place: "the list",
		});

	it("prefers an exact match", () => {
		expect(pickFrom(["Oat milk", "Milk"], "milk")).toBe("Milk");
	});

	it("refuses different items that only look alike without their brackets or amounts", () => {
		expect(() =>
			pickFrom(["Milk (oat, for Sam)", "Milk (whole)"], "milk"),
		).toThrow(Ambiguous);
	});

	it("takes one clear fuzzy best, and refuses close seconds", () => {
		expect(pickFrom(["Domino dark brown sugar", "Bread"], "brown sugar")).toBe(
			"Domino dark brown sugar",
		);
		expect(() =>
			pickFrom(["Coffee beans", "Coffee filters"], "coffee"),
		).toThrow(Ambiguous);
		expect(() => pickFrom(["Bread"], "socks")).toThrow(NotFound);
	});

	it("takes an exact match among the rest over a close one among those it prefers", () => {
		const preferring = (preferred: string[], rest: string[], asked: string) =>
			bestMatch([...preferred, ...rest], asked, (t) => t, {
				noun: "item",
				pickAmong: ([first]) => first,
				place: "the list",
				state: { prefer: (t) => preferred.includes(t) },
			});
		expect(preferring(["Milk chocolate"], ["Milk"], "milk")).toBe("Milk");
		expect(preferring(["Oat milk"], ["Bread"], "oat milks")).toBe("Oat milk");
		expect(preferring(["Bread"], ["Domino brown sugar"], "brown sugar")).toBe(
			"Domino brown sugar",
		);
	});

	it("looks at the preferred candidates first for a close match, too", () => {
		expect(
			bestMatch(["almond milk", "oat milk"], "milk", (t) => t, {
				noun: "line",
				pickAmong: ([first]) => first,
				place: "the note",
				state: { prefer: (t) => t === "almond milk" },
			}),
		).toBe("almond milk");
	});
});

describe(key, () => {
	it("gives both forms of -ie and -oe words one key", () => {
		expect(key("Cookies")).toBe(key("cookie"));
		expect(key("brownies")).toBe(key("Brownie"));
		expect(key("Shoes")).toBe(key("shoe"));
		expect(key("bananas")).toBe("banana");
	});

	it("sets emoji aside, unless that's all there is", () => {
		expect(key("🥛 Milk")).toBe("milk");
		expect(key("🍎")).not.toBe(key("🍌"));
	});

	it("ignores case, punctuation and plurals", () => {
		expect(key("Bananas")).toBe("banana");
		expect(key("Tomatoes")).toBe("tomato");
		expect(key("Berries")).toBe("berry");
		expect(key("Jerry’s glass")).toBe("jerry glass");
	});
});

describe(emojiAgree, () => {
	it("tells apart items whose emoji differ, but not one without emoji", () => {
		expect(emojiAgree("🎂 Mom", "🎁 Mom")).toBe(false);
		expect(emojiAgree("milk", "🥛 Milk")).toBe(true);
		expect(identity("🎂 Mom")).not.toBe(identity("🎁 Mom"));
	});
});

describe(byItemName, () => {
	it("sorts by name, not by a leading amount", () => {
		expect(
			["milk", "4 lemons", "2 dozen eggs", "bananas"].sort(byItemName),
		).toEqual(["bananas", "2 dozen eggs", "4 lemons", "milk"]);
	});
});
