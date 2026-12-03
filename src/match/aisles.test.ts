import { describe, expect, it } from "vitest";

import { aisle } from "./aisles.ts";

describe(aisle, () => {
	it.each([
		["Domino dark brown sugar", "pantry"],
		["ice cream", "frozen"],
		["Hot dogs", "meat & seafood"],
		["Frozen peas", "frozen"],
		["Paper towels", "household"],
		["socks", "other"],
		["Regular coffee beans", "pantry"],
		["green beans", "produce"],
		["black beans", "pantry"],
	])("%s is in %s", (item, want) => {
		expect(aisle(item)).toBe(want);
	});
});

describe("aisle words", () => {
	it("puts soda with drinks, and baking soda in the pantry", () => {
		expect(aisle("soda")).toBe("drinks");
		expect(aisle("baking soda")).toBe("pantry");
	});
});
